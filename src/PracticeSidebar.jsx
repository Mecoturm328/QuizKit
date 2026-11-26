import React from 'react';
import './practice-sidebar.css';
export default function PracticeSidebar({
  children,
  className = ''
}) {
  return <aside className={'practice-side practice-viewport-sidebar' + (className ? ' ' + className : '')}>
    {children}
  </aside>;
}
