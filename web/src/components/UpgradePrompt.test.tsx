import { App } from 'antd';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpgradePlan, UpgradeTask } from '../api/types';
import { AppVersionContext } from '../appName';
import UpgradePrompt from './UpgradePrompt';

const apiMocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../api/client', () => ({ api: apiMocks }));
vi.mock('../responsive', () => ({ useResponsive: () => ({ isMobile: false }) }));

function task(key: string, title: string, mode: UpgradeTask['mode'] = 'optional'): UpgradeTask {
  return {
    key, title, mode, description: '修正当前显示，保留历史账单。', targetVersion: '0.4.1', order: 1,
    executeLabel: '现在执行', ignoreLabel: mode === 'optional' ? '忽略更新' : null,
    status: 'awaiting_decision', total: 2, processed: 0, succeeded: 0, unchanged: 0, failed: 0, error: null,
  };
}

function plan(tasks: UpgradeTask[]): UpgradePlan {
  return {
    id: 8, fromVersion: '0.4.0', toVersion: '0.4.2', status: 'awaiting_decision',
    hasRequired: tasks.some((item) => item.mode === 'required'), runtimeMode: 'optional_wait', error: null,
    tasks, migrations: tasks.map((item) => ({ ...item, summary: null })),
  };
}

describe('整批确认升级选择', () => {
  beforeEach(() => vi.clearAllMocks());

  it('平安、民生、广发分别展示文案与选择，按银行提交执行或忽略', async () => {
    const definitions = [
      { key: 'pab-details-repair-085-v1', title: '补齐平安美元明细',
        description: '重新读取平安现有美元账单的来源邮件，补齐遗漏的美元交易及原币金额。保留已有还款记录。',
        summary: '需要复核 平安银行 84 封邮件，实际修复数量以原文核对结果为准。',
        ignoreWarning: '忽略后，平安历史美元明细的遗漏会保留。新邮件按新版规则解析。系统将不再提供本次迁移服务。' },
      { key: 'cmbc-details-repair-085-v1', title: '修正民生美元明细',
        description: '重新读取民生现有美元账单的来源邮件，将错记为人民币的美元交易归回美元账户，并补齐原币金额和币种。保留已有还款记录。',
        summary: '需要复核 民生银行 71 封邮件，实际修复数量以原文核对结果为准。',
        ignoreWarning: '忽略后，民生历史美元明细的币种错误及原币信息遗漏会保留。新邮件按新版规则解析。系统将不再提供本次迁移服务。' },
      { key: 'cgb-statement-recovery-085-v1', title: '补录广发历史账单',
        description: '重新读取已记录为未匹配的广发账单邮件，补录促销式标题下遗漏的账单和明细。同卡、同账期、同币种已经存在的账单会保留。',
        summary: '需要复核 广发银行 60 封邮件，实际修复数量以原文核对结果为准。',
        ignoreWarning: '忽略后，这批历史广发账单将继续缺失。新邮件按新版标题规则识别。系统将不再提供本次迁移服务。' },
    ];
    const current = plan(definitions.map((definition, index) => ({ ...task(definition.key, definition.title),
      description: definition.description, ignoreWarning: definition.ignoreWarning, targetVersion: '0.8.5', order: index + 1 })));
    current.fromVersion = '0.8.4';
    current.toVersion = '0.8.5';
    current.migrations.forEach((migration, index) => { migration.summary = definitions[index].summary; });
    apiMocks.get.mockResolvedValue(current);
    apiMocks.post.mockResolvedValue({ ...current, status: 'executing' });
    const user = userEvent.setup();
    render(<App><UpgradePrompt /></App>);
    await screen.findByText('补齐平安美元明细');
    expect(screen.getAllByRole('radiogroup')).toHaveLength(3);
    expect(screen.queryByText('修正平安与民生外币明细')).toBeNull();
    for (const definition of definitions) {
      expect(screen.getByText(definition.description)).toBeTruthy();
      expect(screen.getByText(definition.summary)).toBeTruthy();
      const choice = within(screen.getByRole('radiogroup', { name: definition.title }));
      expect((choice.getByRole('radio', { name: '执行' }) as HTMLInputElement).checked).toBe(true);
      await user.click(choice.getByText('忽略'));
      expect(screen.getByRole('alert').textContent).toBe(definition.ignoreWarning);
      for (const other of definitions.filter(candidate => candidate.key !== definition.key)) {
        const selection = within(screen.getByRole('radiogroup', { name: other.title }));
        expect((selection.getByRole('radio', { name: '执行' }) as HTMLInputElement).checked).toBe(true);
      }
      expect(apiMocks.post).not.toHaveBeenCalled();
      await user.click(choice.getByText('执行'));
      expect(screen.queryByRole('alert')).toBeNull();
    }
    await user.click(within(screen.getByRole('radiogroup', { name: '补齐平安美元明细' })).getByText('忽略'));
    await user.click(within(screen.getByRole('radiogroup', { name: '补录广发历史账单' })).getByText('忽略'));
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: '确认并继续' }));
    expect(apiMocks.post).toHaveBeenCalledWith('/api/upgrades/decisions', { planId: 8, decisions: [
      { key: 'pab-details-repair-085-v1', action: 'ignore' },
      { key: 'cmbc-details-repair-085-v1', action: 'approve' },
      { key: 'cgb-statement-recovery-085-v1', action: 'ignore' },
    ] });
  });

  it('多个可选项目只在底部确认一次，切换选择不发送请求', async () => {
    const current = plan([task('bill', '修正本期账单状态'), task('card', '修正卡片关系')]);
    current.migrations[0].summary = '平安银行 · 共 2 张卡的本期账单';
    current.migrations[1].summary = '工商银行 · 共 26 封已识别的历史账单邮件';
    current.migrations[1].description = '将从已绑定邮箱重新读取上述邮件，修正旧版未完整识别的主副卡关系。';
    current.tasks[0].ignoreWarning = '忽略后，本期仍可能显示「未取得账单」并产生多余提醒；收到下期账单后会正常处理。系统将不再提供本次迁移服务。';
    apiMocks.get.mockResolvedValue(current);
    apiMocks.post.mockResolvedValue({ ...current, status: 'executing' });
    const user = userEvent.setup();
    render(<App><UpgradePrompt /></App>);
    await screen.findByText('修正本期账单状态');
    expect(screen.getByText('平安银行 · 共 2 张卡的本期账单')).toBeTruthy();
    expect(screen.getByText('工商银行 · 共 26 封已识别的历史账单邮件')).toBeTruthy();
    expect(screen.getByText(/从已绑定邮箱重新读取上述邮件/)).toBeTruthy();
    expect(screen.queryByText(/招商银行|民生银行|华夏银行/)).toBeNull();
    expect(screen.queryByText(/等待决定期间|不再提供执行入口|忽略后/)).toBeNull();
    expect(screen.queryByRole('button', { name: '现在执行' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    const selection = within(screen.getByRole('radiogroup', { name: '修正本期账单状态' }));
    const options = selection.getAllByRole('radio');
    expect(options[0]).toBe(selection.getByRole('radio', { name: '忽略' }));
    expect(options[1]).toBe(selection.getByRole('radio', { name: '执行' }));
    expect(selection.queryByText('推荐')).toBeNull();
    expect((options[1] as HTMLInputElement).checked).toBe(true);
    await user.click(selection.getByText('忽略'));
    expect((selection.getByRole('radio', { name: '忽略' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(current.tasks[0].ignoreWarning);
    expect(screen.getByRole('radiogroup', { name: '修正本期账单状态' }).getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
    expect(apiMocks.post).not.toHaveBeenCalled();
    await user.click(selection.getByText('执行'));
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(selection.getByText('忽略'));
    expect(screen.getByRole('alert').textContent).toContain('系统将不再提供本次迁移服务。');
    await user.click(screen.getByRole('button', { name: '确认并继续' }));

    expect(apiMocks.post).toHaveBeenCalledTimes(1);
    expect(apiMocks.post).toHaveBeenCalledWith('/api/upgrades/decisions', {
      planId: 8, decisions: [{ key: 'bill', action: 'ignore' }, { key: 'card', action: 'approve' }],
    });
  });

  it('notice 项目内嵌口径选择，确认时先保存设置再 approve', async () => {
    const current = plan([task('overdue-basis-notice-v1', '新增逾期提醒设置', 'notice')]);
    apiMocks.get.mockResolvedValue(current);
    apiMocks.put.mockResolvedValue({ ok: true });
    apiMocks.post.mockResolvedValue({ ...current, status: 'executing' });
    const user = userEvent.setup();
    render(<App><UpgradePrompt /></App>);
    await screen.findByText('新增逾期提醒设置');
    expect(screen.queryByText('新选项')).toBeNull();
    // notice 只告知新选项，不提供忽略/执行二选一，也没有忽略警告。
    expect(screen.queryByText('忽略')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByRole('radio', { name: /未全额还清/ }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByText('未还最低还款额'));
    await user.click(screen.getByRole('button', { name: '确认并继续' }));
    expect(apiMocks.put).toHaveBeenCalledWith('/api/settings/overdue-basis', { basis: 'minimum' });
    expect(apiMocks.put.mock.invocationCallOrder[0]).toBeLessThan(apiMocks.post.mock.invocationCallOrder[0]);
    expect(apiMocks.post).toHaveBeenCalledWith('/api/upgrades/decisions', {
      planId: 8, decisions: [{ key: 'overdue-basis-notice-v1', action: 'approve' }],
    });
  });

  it('处理上次的升级时说明当前程序版本和后续提示', async () => {
    const current = plan([task('abc', '补齐农行历史账单')]);
    current.toVersion = '0.8.4';
    apiMocks.get.mockResolvedValue(current);
    render(<AppVersionContext.Provider value="0.9.1"><App><UpgradePrompt /></App></AppVersionContext.Provider>);
    expect(await screen.findByText('继续上次升级')).toBeTruthy();
    expect(screen.getByText(/当前程序版本为 0.9.1/).textContent).toContain('有需要确认的项目时会再次提示');
  });

  it('必选项目不提供忽略，混合计划同一次确认', async () => {
    const current = plan([task('required', '修正必要数据', 'required'), task('optional', '修正本期账单状态')]);
    current.migrations.push({ key: 'silent', mode: 'silent', title: '后台静默修正', description: '不需要用户关心', targetVersion: '0.4.2', order: 2, total: 2, summary: '静默影响范围' });
    apiMocks.get.mockResolvedValue(current);
    apiMocks.post.mockResolvedValue({ ...current, status: 'executing' });
    const user = userEvent.setup();
    render(<App><UpgradePrompt /></App>);
    await screen.findByText('修正必要数据');
    expect(screen.queryByText(/后台静默修正|不需要用户关心|静默影响范围|自动更新/)).toBeNull();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(apiMocks.post).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '确认并继续' }));
    expect(apiMocks.post).toHaveBeenCalledWith('/api/upgrades/decisions', {
      planId: 8, decisions: [{ key: 'required', action: 'approve' }, { key: 'optional', action: 'approve' }],
    });
  });

  it('必选失败只能重试，提交失败保留选择供再次确认', async () => {
    const current = plan([{ ...task('required', '修正必要数据', 'required'), status: 'failed' }]);
    current.status = 'failed';
    apiMocks.get.mockResolvedValue(current);
    apiMocks.post.mockRejectedValue(new Error('连接失败，请重试'));
    const user = userEvent.setup();
    render(<App><UpgradePrompt /></App>);
    await screen.findByText('修正必要数据');
    expect(screen.queryByRole('radio')).toBeNull();
    await user.click(screen.getByRole('button', { name: /^重\s*试$/ }));
    await screen.findByText('连接失败，请重试');
    // jsdom 29 的可访问名称计算会把退场 loading 图标的 aria-label 计入按钮名称（"loading 重 试"），
    // 因此只锚定尾部文字；页面中名称以「重试」结尾的按钮唯一。
    await waitFor(() => expect(screen.getByRole('button', { name: /重\s*试$/ }).hasAttribute('disabled')).toBe(false));
    expect(apiMocks.post).toHaveBeenCalledTimes(1);
  });

  it('可选项目执行失败后忽略，说明已完成的修改不会撤回', async () => {
    const current = plan([{ ...task('optional', '修正卡片关系'), status: 'failed', processed: 1, succeeded: 1,
      ignoreWarning: '忽略后，未处理的历史账单会保留原有卡片关系；新账单仍会正常识别。系统将不再提供本次迁移服务。' }]);
    current.status = 'failed';
    apiMocks.get.mockResolvedValue(current);
    const user = userEvent.setup();
    render(<App><UpgradePrompt /></App>);
    await screen.findByText('修正卡片关系');
    await user.click(within(screen.getByRole('radiogroup', { name: '修正卡片关系' })).getByText('忽略'));
    expect(screen.getByRole('alert').textContent).toContain('已经完成的修改会保留');
    expect(screen.getByRole('alert').textContent).toContain(current.tasks[0].ignoreWarning);
    expect(screen.getByRole('alert').textContent).not.toContain('本次更新');
    expect(screen.getByRole('button', { name: '确认并继续' })).toBeTruthy();
    expect(apiMocks.post).not.toHaveBeenCalled();
  });

  it('只有静默项目时不出现弹窗，结束后也不提示用户', async () => {
    const current = plan([]);
    current.status = 'executing';
    current.migrations.push({ key: 'silent', mode: 'silent', title: '后台静默修正', description: '不需要用户关心', targetVersion: '0.4.2', order: 2, total: 2, summary: null });
    apiMocks.get.mockResolvedValueOnce(current).mockResolvedValue(null);
    const { container } = render(<App><UpgradePrompt /></App>);
    await waitFor(() => expect(apiMocks.get).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/系统升级已完成|后台静默修正/)).toBeNull();
    expect(container.querySelector('.upgrade-flow')).toBeNull();
    expect(apiMocks.post).not.toHaveBeenCalled();
  });

  it('确认时已经完成的修复也显示具体结果', async () => {
    const current = plan([task('repair', '修复账单金额错误与明细遗漏', 'required')]);
    apiMocks.get.mockResolvedValueOnce(current).mockResolvedValue({ version: '0.5.0', counts: {
      correctedBills: 2, addedBills: 1, addedTransactions: 3, correctedTransactions: 0, removedTransactions: 0,
      restoredRepayments: 1, fallbackMinimumBills: 0, unavailableMails: 0,
    }, incomplete: [] });
    apiMocks.post.mockResolvedValue(null);
    render(<App><UpgradePrompt /></App>);
    await screen.findByText('修复账单金额错误与明细遗漏');
    await userEvent.click(screen.getByRole('button', { name: '确认并继续' }));
    expect(await screen.findByText('修正账单 2 笔')).toBeTruthy();
    expect(screen.getByText('补建账单 1 笔')).toBeTruthy();
  });
  it('工行范围按全部历史候选展示，忽略后果按选择展开，完成广播刷新', async () => {
    const current = plan([task('icbc-foreign-amount-repair-080-v1', '修正工行外币账单')]);
    current.toVersion = '0.8.0';
    current.migrations[0].summary = '全部历史需复核：工商银行 25 笔外币账单／25 封邮件。\n近一个月候选恢复待还：1 笔（按 2026-10-26 执行，还款日从 2026-09-26 起）。\n以上是候选数量，实际修正和恢复以原文复核结果为准。';
    current.tasks[0].ignoreWarning = '忽略后，尚未修正的历史外币金额会继续影响统计，近期错误的已还状态也会保留；后续新邮件按修复后的规则处理。系统将不再提供本次迁移服务。';
    apiMocks.get.mockResolvedValueOnce(current).mockResolvedValue({ kind: 'icbc-foreign', version: '0.8.0', counts: {
      correctedBills: 12, addedBills: 0, addedTransactions: 0, correctedTransactions: 0, removedTransactions: 0,
      restoredRepayments: 1, fallbackMinimumBills: 0, unavailableMails: 0, uncertainRepayments: 2 }, incomplete: [] });
    apiMocks.post.mockResolvedValue(null);
    const changed = vi.fn(); window.addEventListener('app:data-changed', changed);
    const user = userEvent.setup(); render(<App><UpgradePrompt /></App>);
    await screen.findByText('修正工行外币账单');
    expect(screen.getByText(/全部历史需复核：工商银行 25 笔.*近一个月候选恢复待还：1 笔.*2026-09-26/)).toBeTruthy();
    await user.click(within(screen.getByRole('radiogroup', { name: '修正工行外币账单' })).getByText('忽略'));
    expect(screen.getByRole('alert').textContent).toBe(current.tasks[0].ignoreWarning);
    await user.click(within(screen.getByRole('radiogroup', { name: '修正工行外币账单' })).getByText('执行'));
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(screen.getByRole('button', { name: '确认并继续' }));
    expect(await screen.findByText('修正账单 12 笔')).toBeTruthy();
    expect(screen.getByText('2 笔账单金额已修正，还款状态未变')).toBeTruthy();
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener('app:data-changed', changed);
  });

  function mailboxFailurePlan() {
    const current = plan([{ ...task('repair', '修复历史账单'), status: 'failed', failed: 2, succeeded: 4 }]);
    current.status = 'failed';
    current.runtimeMode = 'failed';
    current.mailboxFailures = [1, 2].map(id => ({ id, email: `mail${id}@example.test`, imapHost: 'imap.qq.com',
      imapPort: 993, tls: true, authUser: `mail${id}@example.test` }));
    return current;
  }

  it('明确邮箱失败时同时设置多个邮箱，保存只返回原弹窗，用户点重试才继续迁移', async () => {
    const current = mailboxFailurePlan();
    apiMocks.get.mockResolvedValue(current);
    apiMocks.put.mockResolvedValue({ ok: true });
    apiMocks.post.mockResolvedValue({ ...current, status: 'executing' });
    const user = userEvent.setup();
    render(<App><UpgradePrompt /></App>);
    const settings = await screen.findByRole('dialog', { name: '邮箱设置' });
    for (const id of [1, 2]) {
      const account = within(settings).getByRole('region', { name: `mail${id}@example.test` });
      await user.type(within(account).getByLabelText('授权码（留空则不修改）'), `synthetic-code-${id}`);
    }
    await user.click(within(settings).getByRole('button', { name: '完成设置' }));
    await screen.findByText('修复历史账单');
    expect(apiMocks.put).toHaveBeenCalledWith('/api/email/accounts/configurations', { accounts: current.mailboxFailures!.map(account => ({
      ...account, authPassword: `synthetic-code-${account.id}`,
    })) });
    expect(apiMocks.post).not.toHaveBeenCalled();
    expect(screen.queryByText('查看并重试')).toBeNull();
    await user.click(screen.getByRole('button', { name: /^重\s*试$/ }));
    expect(apiMocks.post).toHaveBeenCalledWith('/api/upgrades/decisions', { planId: 8, decisions: [{ key: 'repair', action: 'approve' }] });
  });

  it('邮箱验证失败保留所有输入，取消返回迁移弹窗后仍能再次设置邮箱', async () => {
    apiMocks.get.mockResolvedValue(mailboxFailurePlan());
    apiMocks.put.mockRejectedValue(new Error('mail2@example.test 无法连接'));
    const user = userEvent.setup();
    render(<App><UpgradePrompt /></App>);
    const settings = await screen.findByRole('dialog', { name: '邮箱设置' });
    await user.click(within(settings).getByRole('button', { name: '完成设置' }));
    expect(await screen.findByText('mail2@example.test 无法连接')).toBeTruthy();
    expect(apiMocks.post).not.toHaveBeenCalled();
    await user.click(within(settings).getByRole('button', { name: /^取\s*消$/ }));
    await screen.findByText('修复历史账单');
    await user.click(screen.getByRole('button', { name: '设置邮箱' }));
    expect(await screen.findByRole('dialog', { name: '邮箱设置' })).toBeTruthy();
  });
});
