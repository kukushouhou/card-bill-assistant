import { describe, expect, it } from 'vitest';
import { theme } from 'antd';
import modern from '../../../server/skins/modern/1.0.0/skin.json';
import { skinTheme } from './runtime';
import { parseFontSizePreferences, typographyVariables } from './typography';

describe('全站主题字级与两端字号偏好', () => {
  it('损坏或旧缓存分别回落，不覆盖另一端的有效选择', () => {
    expect(parseFontSizePreferences('{')).toEqual({ desktop: 'standard', mobile: 'standard' });
    expect(parseFontSizePreferences('{"desktop":"large","mobile":99}')).toEqual({ desktop: 'large', mobile: 'standard' });
    expect(parseFontSizePreferences('{"mobile":"extra-large"}')).toEqual({ desktop: 'standard', mobile: 'extra-large' });
  });
  it('自定义皮肤的正文、辅助、标题、行高和手机库全部消费同一主题，旧图表字号不形成独立覆盖', () => {
    const skin = { ...modern.variants['mobile-light'].tokens, fontSize: 17, chart: { ...modern.variants['mobile-light'].tokens.chart, axisFontSize: 11 } };
    const standard = theme.getDesignToken(skinTheme(skin, false));
    const large = theme.getDesignToken(skinTheme(skin, true, false, 'extra-large'));
    const vars = typographyVariables(large);
    expect(large.fontSize).toBe(23.8);
    expect(Number(large.fontSizeSM)).toBeGreaterThan(Number(standard.fontSizeSM));
    expect(Number(large.fontSizeHeading3)).toBeGreaterThan(Number(standard.fontSizeHeading3));
    expect(vars['--adm-font-size-4']).toBe(`${large.fontSizeSM}px`);
    expect(vars['--adm-font-size-main']).toBe(vars['--ant-font-size']);
    expect(vars['--ant-font-size-heading-3']).toBe(`${large.fontSizeHeading3}px`);
    expect(vars['--ant-line-height']).toBe(String(large.lineHeight));
    expect(Number(large.controlHeight)).toBeGreaterThan(Number(standard.controlHeight));
  });
});
