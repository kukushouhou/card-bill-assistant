import { describe, expect, it } from 'vitest';
import { ApiError, formatValidationIssues, parsePositiveInt } from '../src/lib/errors';

describe('参数校验错误格式化', () => {
  it('缺少必填字段时不暴露 Zod 英文类型错误', () => {
    expect(formatValidationIssues([{
      code: 'invalid_type',
      message: 'Invalid input: expected string, received undefined',
    }])).toBe('缺少必填参数');
  });

  it('类型错误与 Zod v4 默认英文枚举/边界/正则报错统一中文化，业务自定义提示保持不变', () => {
    expect(formatValidationIssues([
      {
        code: 'invalid_type',
        message: 'Invalid input: expected boolean, received string',
      },
      {
        code: 'invalid_value',
        message: 'Invalid option: expected one of "1m"|"3m"|"all"',
      },
      {
        code: 'too_small',
        message: 'Too small: expected number to be >=1',
      },
      {
        code: 'too_small',
        message: '密码长度至少 8 位',
      },
    ])).toBe('参数格式不正确; 参数格式不正确; 参数格式不正确; 密码长度至少 8 位');
  });

  it('parsePositiveInt 接受合法正整数并拒绝非数字、小数、0、负数和溢出整数', () => {
    expect(parsePositiveInt('1')).toBe(1);
    expect(parsePositiveInt(42)).toBe(42);
    for (const invalid of ['abc', '1.5', '12abc', '0', '-3', '3000000000', '', undefined, null, true, ['1'], {}]) {
      expect(() => parsePositiveInt(invalid, '账单 ID')).toThrowError(ApiError);
      try {
        parsePositiveInt(invalid, '账单 ID');
      } catch (err) {
        expect((err as ApiError).status).toBe(400);
        expect((err as ApiError).message).toBe('非法账单 ID');
      }
    }
  });
});
