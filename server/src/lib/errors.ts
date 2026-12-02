import type { Request, Response, NextFunction, RequestHandler } from 'express';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

interface ValidationIssue {
  code?: string;
  message: string;
}

/** 避免把 Zod 默认的英文类型错误直接暴露给页面。 */
export function formatValidationIssues(issues: ValidationIssue[]): string {
  const detail = issues.map((issue) => {
    let message = issue.message;
    if (issue.code === 'invalid_type' && message.startsWith('Invalid input: expected ')) {
      message = message.endsWith('received undefined') ? '缺少必填参数' : '参数格式不正确';
    } else if (/^(?:Invalid (?:input|option|string|value|union|number|date|enum)|Too (?:small|big):|Unrecognized key)/i.test(message)) {
      message = '参数格式不正确';
    }
    return message;
  }).join('; ');
  return detail || '参数校验失败';
}

export const MAX_INT32 = 2_147_483_647;
export const MAX_PAGE = 1_000_000;

/** 统一解析路由正整数参数（1..2147483647），杜绝 NaN/小数/越界整数穿透 Prisma 触发 500 */
export function parsePositiveInt(raw: unknown, label = 'ID'): number {
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new ApiError(400, `非法${label}`);
  }
  if (typeof raw === 'string' && !/^\d+$/.test(raw.trim())) {
    throw new ApiError(400, `非法${label}`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_INT32) {
    throw new ApiError(400, `非法${label}`);
  }
  return n;
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}
