import { useLayoutEffect } from 'react';
import { theme } from 'antd';
import { typographyVariables } from './typography';

/** 主页面和隔离预览各自发布当前主题字级，覆盖普通 DOM 与手机库的 body 弹层。 */
export default function TypographyScope({ root = document.documentElement }: { root?: HTMLElement }) {
  const { token } = theme.useToken();
  useLayoutEffect(() => {
    const values = typographyVariables(token);
    const previous = Object.keys(values).map(name => [name, root.style.getPropertyValue(name)] as const);
    for (const [name, value] of Object.entries(values)) root.style.setProperty(name, value);
    return () => {
      for (const [name, value] of previous) {
        if (value) root.style.setProperty(name, value);
        else root.style.removeProperty(name);
      }
    };
  }, [root, token]);
  return null;
}
