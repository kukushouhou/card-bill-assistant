import { Card, Segmented, theme } from 'antd';
import { useSkin } from './SkinProvider';
import { skinTheme } from './runtime';
import { FONT_SIZE_OPTIONS, type FontSizePreset, type TypographyDevice } from './typography';

export function FontSizeControl({ device, preview = false }: { device: TypographyDevice; preview?: boolean }) {
  const { fontSizes, setFontSize, skin, variant } = useSkin();
  const label = device === 'desktop' ? '电脑端字体大小' : '手机端字体大小';
  const dark = variant.endsWith('dark');
  const tokens = skin.manifest.variants[`${device}-${dark ? 'dark' : 'light'}`].tokens;
  const previewToken = theme.getDesignToken(skinTheme(tokens, dark, false, fontSizes[device]));
  return <section className={'font-size-setting' + (preview ? ' font-size-setting-with-preview' : '')} data-device={device} aria-label={label}>
    <div className="font-size-setting-heading"><span>{preview ? device === 'desktop' ? '电脑端' : '手机端' : label}</span><Segmented block aria-label={label} value={fontSizes[device]} options={FONT_SIZE_OPTIONS} onChange={value => setFontSize(device, value as FontSizePreset)} /></div>
    {preview && <div className="font-size-preview" aria-label={label + '预览'} style={{ fontSize: previewToken.fontSize, lineHeight: previewToken.lineHeight, fontFamily: previewToken.fontFamily }}><strong>账单金额 ¥1,280.00</strong><span>请在还款日前完成还款</span></div>}
  </section>;
}

export default function FontSizeSettings() {
  const { variant } = useSkin();
  const devices: TypographyDevice[] = variant.startsWith('mobile') ? ['mobile', 'desktop'] : ['desktop', 'mobile'];
  return <Card title="字体大小" className="settings-card font-size-card" aria-label="字体大小设置"><div className="font-size-settings">{devices.map(device => <FontSizeControl key={device} device={device} preview />)}</div></Card>;
}
