import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ findMany: vi.fn(), upsert: vi.fn() }));
const prepare = vi.hoisted(() => vi.fn());
const blocked = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: { appSetting: db } }));
vi.mock('../src/modules/reminders/occurrence-generation', () => ({ prepareAllReminderOccurrences: prepare }));
vi.mock('../src/modules/upgrades/upgrade.runtime', () => ({ isUpgradeBusinessBlocked: blocked }));

function clock(time: string, date = '2026-11-26') {
  vi.setSystemTime(new Date(date + 'T' + time + ':00+08:00'));
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clock('00:00');
  db.findMany.mockResolvedValue([{ key: 'installedAt', value: 'installed' }]);
  prepare.mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('北京时间期次生成与持久成功日', () => {
  it('连续失败只在零点、十分、二十分和其后各整点重试，次日继续', async () => {
    const { runOccurrenceJob } = await import('../src/jobs/occurrence-job');
    prepare.mockRejectedValue(new Error('部分规则失败'));
    const attempts = [];
    for (let minute = 0; minute < 1440; minute += 10) {
      const time = [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
      clock(time);
      const calls = prepare.mock.calls.length;
      await runOccurrenceJob();
      if (prepare.mock.calls.length !== calls) attempts.push(minute);
    }
    expect(attempts).toEqual([0, 10, 20, ...Array.from({ length: 23 }, (_, i) => (i + 1) * 60)]);
    expect(db.upsert).not.toHaveBeenCalled();
    clock('00:00', '2026-11-27');
    prepare.mockResolvedValue(undefined);
    await runOccurrenceJob();
    expect(db.upsert.mock.calls[0][0].update.value).toBe('2026-11-27');
  });

  it('补齐后标记写入失败不算成功，00:20 成功后当天不再查库', async () => {
    const { runOccurrenceJob } = await import('../src/jobs/occurrence-job');
    prepare.mockRejectedValueOnce(new Error('规则失败'));
    db.upsert.mockRejectedValueOnce(new Error('保存失败')).mockResolvedValue({});
    await runOccurrenceJob();
    for (const slot of ['00:10', '00:20', '01:00', '23:50']) { clock(slot); await runOccurrenceJob(); }
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(db.upsert).toHaveBeenCalledTimes(2);
    expect(db.findMany).toHaveBeenCalledTimes(1);
  });

  it('同日重启读取成功日后直接跳过；升级解除后的首个检查点补缺', async () => {
    const { runOccurrenceJob } = await import('../src/jobs/occurrence-job');
    db.findMany.mockResolvedValue([{ key: 'installedAt', value: 'installed' },
      { key: 'reminders.occurrences.generatedThrough', value: '2026-11-26' }]);
    clock('09:23');
    await runOccurrenceJob();
    expect(prepare).not.toHaveBeenCalled();
    clock('09:30', '2026-11-27');
    blocked.mockReturnValue(true);
    await runOccurrenceJob();
    blocked.mockReturnValue(false);
    clock('09:40', '2026-11-27');
    await runOccurrenceJob();
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('上一轮跨日尚未完成时不叠加，也不把昨天的成功记到今天', async () => {
    const { runOccurrenceJob } = await import('../src/jobs/occurrence-job');
    let finish!: () => void;
    prepare.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    clock('23:00');
    const task = runOccurrenceJob();
    await Promise.resolve();
    clock('00:00', '2026-11-27');
    const same = runOccurrenceJob();
    expect(prepare).toHaveBeenCalledTimes(1);
    finish();
    await Promise.all([task, same]);
    expect(db.upsert.mock.calls[0][0].update.value).toBe('2026-11-26');
    await runOccurrenceJob();
    expect(db.upsert.mock.calls[1][0].update.value).toBe('2026-11-27');
  });

  it('每日推送前 force=true 在退避窗口内也会强制补齐当日实例', async () => {
    const { runOccurrenceJob } = await import('../src/jobs/occurrence-job');
    prepare.mockRejectedValueOnce(new Error('08:00 瞬时失败')).mockResolvedValue(undefined);
    clock('08:00', '2026-11-28');
    await runOccurrenceJob();
    expect(db.upsert).not.toHaveBeenCalled();

    // 08:35 处于 09:00 前的退避窗口内，普通轮询跳过，但推送前 force=true 立即补齐
    clock('08:35', '2026-11-28');
    await runOccurrenceJob();
    expect(prepare).toHaveBeenCalledTimes(1);

    await runOccurrenceJob(new Date(), { force: true });
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(db.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { value: '2026-11-28' },
    }));
  });

  it('多个并发等待者在前一轮跨日完成后严格串行，不会双跑或提前放行 waitForOccurrenceJob', async () => {
    const { runOccurrenceJob, waitForOccurrenceJob } = await import('../src/jobs/occurrence-job');
    db.upsert.mockResolvedValue({});
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    prepare
      .mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve; }))
      .mockImplementationOnce(() => new Promise<void>(resolve => { finishSecond = resolve; }));

    clock('23:59', '2026-11-28');
    const p1 = runOccurrenceJob();
    await Promise.resolve();

    clock('00:00', '2026-11-29');
    const p2 = runOccurrenceJob();
    const p3 = runOccurrenceJob(new Date(), { force: true });

    finishFirst();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(prepare).toHaveBeenCalledTimes(2);

    let drained = false;
    const drainPromise = waitForOccurrenceJob().then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(false);

    finishSecond();
    await Promise.all([p1, p2, p3, drainPromise]);
    expect(drained).toBe(true);
    expect(prepare).toHaveBeenCalledTimes(2);
  });
});
