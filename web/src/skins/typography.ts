import type { GlobalToken } from 'antd';

export type FontSizePreset = 'standard' | 'large' | 'extra-large';
export type TypographyDevice = 'desktop' | 'mobile';
export type FontSizePreferences = Record<TypographyDevice, FontSizePreset>;
export const FONT_SIZE_STORAGE_KEY = 'appearance.font-sizes';
export const FONT_SIZE_OPTIONS = [
  { value: 'standard', label: '标准' },
  { value: 'large', label: '大' },
  { value: 'extra-large', label: '特大' },
] satisfies Array<{ value: FontSizePreset; label: string }>;

export function parseFontSizePreferences(value: string | null): FontSizePreferences {
  const valid = (preset: unknown): FontSizePreset => preset === 'large' || preset === 'extra-large' ? preset : 'standard';
  try {
    const stored = JSON.parse(value ?? 'null');
    return { desktop: valid(stored?.desktop), mobile: valid(stored?.mobile) };
  } catch { return { desktop: 'standard', mobile: 'standard' }; }
}

/** 只调整主题种子，正文、辅助文字、标题及行高全部交给 Ant Design 推导。 */
export function fontSizeForPreset(base: number, preset: FontSizePreset): number {
  const ratio = preset === 'extra-large' ? 1.4 : preset === 'large' ? 1.2 : 1;
  return Math.round(base * ratio * 100) / 100;
}

/** 跨组件库及 body 弹层共享 Ant Design 字级、控件高度与间距，不另设尺寸表。 */
export function typographyVariables(token: GlobalToken): Record<string, string> {
  const values: Record<string, string> = {
    '--font-size': `${token.fontSize}px`, '--font-family': token.fontFamily,
    '--ant-font-family': token.fontFamily, '--adm-font-family': token.fontFamily,
    '--adm-font-size-main': `${token.fontSize}px`,
  };
  const sizes = {
    'font-size': token.fontSize, 'font-size-sm': token.fontSizeSM,
    'font-size-lg': token.fontSizeLG, 'font-size-xl': token.fontSizeXL,
    'font-size-heading-1': token.fontSizeHeading1, 'font-size-heading-2': token.fontSizeHeading2,
    'font-size-heading-3': token.fontSizeHeading3, 'font-size-heading-4': token.fontSizeHeading4,
    'font-size-heading-5': token.fontSizeHeading5,
    'control-height': token.controlHeight, 'control-height-sm': token.controlHeightSM, 'control-height-lg': token.controlHeightLG,
    padding: token.padding, 'padding-xxs': token.paddingXXS, 'padding-xs': token.paddingXS,
    'padding-sm': token.paddingSM, 'padding-lg': token.paddingLG, 'padding-xl': token.paddingXL,
    margin: token.margin, 'margin-xxs': token.marginXXS, 'margin-xs': token.marginXS,
    'margin-sm': token.marginSM, 'margin-lg': token.marginLG, 'margin-xl': token.marginXL,
    'line-width': token.lineWidth,
  };
  for (const [name, value] of Object.entries(sizes)) values[`--ant-${name}`] = `${value}px`;
  const heights = {
    'line-height': token.lineHeight, 'line-height-sm': token.lineHeightSM, 'line-height-lg': token.lineHeightLG,
    'line-height-heading-1': token.lineHeightHeading1, 'line-height-heading-2': token.lineHeightHeading2,
    'line-height-heading-3': token.lineHeightHeading3, 'line-height-heading-4': token.lineHeightHeading4,
    'line-height-heading-5': token.lineHeightHeading5,
  };
  for (const [name, value] of Object.entries(heights)) values[`--ant-${name}`] = String(value);
  // 手机库原有十个字号入口按辅助、正文、强调三类承接全局主题。
  for (let index = 1; index <= 10; index++) {
    values[`--adm-font-size-${index}`] = `${index <= 4 ? token.fontSizeSM : index <= 7 ? token.fontSize : token.fontSizeLG}px`;
  }
  return values;
}
