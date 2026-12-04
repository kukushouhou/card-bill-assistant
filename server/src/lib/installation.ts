import { prisma } from './prisma';
import { ApiError } from './errors';

/** 只有成功查询且没有标记才能判定未安装；数据库异常不能降级成首次安装。 */
export async function getInstalledAt(): Promise<string | null> {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: 'installedAt' } });
    return row?.value ?? null;
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'UNKNOWN';
    console.error('[database] 安装状态查询失败，错误代码：' + code);
    throw new ApiError(503, '暂时无法读取数据库状态，请稍后重试');
  }
}
