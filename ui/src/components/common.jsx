import { MARK } from '../lib/mark.js';
import React, { useCallback, useRef, useState } from 'react';
import { initials, colorFor, splitPath, STATUS_INFO } from '../lib/format.js';
import { avatarUrl, useAvatarVersion } from '../avatars.js';
import { sizedPicture } from '../lib/pictures.js';
import { isLightColor } from '../theme.js';

const PATHS = {
  eye: <><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" /><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" /><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" /><path d="m1 1 22 22" /></>,
  layers: <><path d="m12 2 10 5-10 5L2 7z" /><path d="m2 17 10 5 10-5" /><path d="m2 12 10 5 10-5" /></>,
  box: <><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><path d="M3.27 6.96 12 12.01l8.73-5.05" /><path d="M12 22.08V12" /></>,
  shield: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />,
  image: <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></>,
  filter: <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" />,
  sparkle: <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8" />,
  pull: <><path d="M12 3v12" /><path d="m6 9 6 6 6-6" /><path d="M5 21h14" /></>,
  push: <><path d="M12 21V9" /><path d="m6 15 6-6 6 6" /><path d="M5 3h14" /></>,
  branch: <><line x1="6" y1="3" x2="6" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></>,
  merge: <><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M6 21V9a9 9 0 0 0 9 9" /></>,
  commit: <><circle cx="12" cy="12" r="4" /><line x1="1.05" y1="12" x2="7" y2="12" /><line x1="17.01" y1="12" x2="22.96" y2="12" /></>,
  stash: <><path d="M4 10v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9" /><path d="M4 10 1.5 6.5" /><path d="m20 10 2.5-3.5" /><path d="M12 2v14" /><path d="m8 12 4 4 4-4" /></>,
  pop: <><path d="M4 10v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9" /><path d="M4 10 1.5 6.5" /><path d="m20 10 2.5-3.5" /><path d="M12 16V2" /><path d="m8 6 4-4 4 4" /></>,
  pilcrow: <><path d="M13 4v16" /><path d="M17 4v16" /><path d="M19 4H9.5a4.5 4.5 0 0 0 0 9H13" /></>,
  chevronsRight: <><path d="m6 17 5-5-5-5" /><path d="m13 17 5-5-5-5" /></>,
  archive: <><polyline points="21 8 21 21 3 21 3 8" /><rect x="1" y="3" width="22" height="5" /><line x1="10" y1="12" x2="14" y2="12" /></>,
  undo: <><path d="M3 7v6h6" /><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" /></>,
  terminal: <><polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" /></>,
  folder: <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />,
  folderPlus: <><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /><line x1="12" y1="11" x2="12" y2="17" /><line x1="9" y1="14" x2="15" y2="14" /></>,
  plus: <><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></>,
  minus: <line x1="5" y1="12" x2="19" y2="12" />,
  x: <><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></>,
  check: <polyline points="20 6 9 17 4 12" />,
  chevronDown: <polyline points="6 9 12 15 18 9" />,
  chevronRight: <polyline points="9 18 15 12 9 6" />,
  chevronUp: <polyline points="18 15 12 9 6 15" />,
  search: <><circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></>,
  laptop: <><rect x="3" y="4" width="18" height="12" rx="2" /><line x1="1" y1="20" x2="23" y2="20" /></>,
  cloud: <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" />,
  tag: <><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><line x1="7" y1="7" x2="7.01" y2="7" /></>,
  refresh: <><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" /></>,
  alert: <><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></>,
  arrowLeft: <><line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" /></>,
  arrowUp: <><line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" /></>,
  swap: <><polyline points="17 3 21 7 17 11" /><line x1="21" y1="7" x2="9" y2="7" /><polyline points="7 13 3 17 7 21" /><line x1="3" y1="17" x2="15" y2="17" /></>,
  arrowDown: <><line x1="12" y1="5" x2="12" y2="19" /><polyline points="19 12 12 19 5 12" /></>,
  more: <><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /><circle cx="5" cy="12" r="1" /></>,
  copy: <><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>,
  download: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></>,
  external: <><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></>,
  file: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></>,
  split: <><rect x="3" y="3" width="18" height="18" rx="2" /><line x1="12" y1="3" x2="12" y2="21" /></>,
  unified: <><line x1="21" y1="10" x2="3" y2="10" /><line x1="21" y1="6" x2="3" y2="6" /><line x1="21" y1="14" x2="3" y2="14" /><line x1="21" y1="18" x2="3" y2="18" /></>,
  fetch: <><polyline points="8 17 12 21 16 17" /><line x1="12" y1="12" x2="12" y2="21" /><path d="M20.88 18.09A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.29" /></>,
  edit: <><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" /></>,
  trash: <><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></>,
  lock: <><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></>,
  key: <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />,
  star: <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />,
  clock: <><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></>,
  home: <><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></>,
  tree: <><path d="M12 2.5 6.5 10h3.5L5.5 16.5h13L14 10h3.5z" /><line x1="12" y1="16.5" x2="12" y2="21.5" /></>,
  radar: <><circle cx="12" cy="12" r="9.5" /><circle cx="12" cy="12" r="5.5" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><line x1="12" y1="12" x2="18.8" y2="5.2" /></>,
  grip: <><circle cx="9" cy="6" r="1.2" fill="currentColor" /><circle cx="15" cy="6" r="1.2" fill="currentColor" /><circle cx="9" cy="12" r="1.2" fill="currentColor" /><circle cx="15" cy="12" r="1.2" fill="currentColor" /><circle cx="9" cy="18" r="1.2" fill="currentColor" /><circle cx="15" cy="18" r="1.2" fill="currentColor" /></>,
  rocket: <><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" /><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" /><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" /><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" /></>,
  github: <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22" />,
  gitlab: <path d="m22 13.29-3.33-10a.42.42 0 0 0-.14-.18.38.38 0 0 0-.22-.11.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18l-2.26 6.67H8.32L6.1 3.26a.42.42 0 0 0-.1-.18.38.38 0 0 0-.26-.08.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18L2 13.29a.74.74 0 0 0 .27.83L12 21l9.69-6.88a.71.71 0 0 0 .31-.83Z" />,
  bitbucket: <><path d="M2.8 3.5h18.4a.7.7 0 0 1 .69.82l-2.6 15.6a.9.9 0 0 1-.89.75H5.6a.9.9 0 0 1-.89-.75L2.11 4.32a.7.7 0 0 1 .69-.82z" /><path d="M9.6 9h4.8l-.9 5.5h-3z" /></>,
  gitea: <><path d="M3 7.5h14v4.5a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6z" /><path d="M17 9h1.5a2.5 2.5 0 0 1 0 5H16" /><path d="M8.5 10v5M8.5 12.5c1.6 0 3-1 3-2.5" /><line x1="7" y1="21" x2="13" y2="21" /></>,
  azure: <><path d="M10.2 3.5 3 19.5h5.2l6.6-16z" /><path d="M14.2 9.2 21 20.5H8.8" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></>,
  pin: <><line x1="12" y1="17" x2="12" y2="22" /><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" /></>,
  pullRequest: <><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><line x1="6" y1="9" x2="6" y2="21" /></>,
  issue: <><circle cx="12" cy="12" r="9.5" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /></>,
  checkCircle: <><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></>,
  xCircle: <><circle cx="12" cy="12" r="10" /><line x1="15" y1="9" x2="9" y2="15" /><line x1="9" y1="9" x2="15" y2="15" /></>,
  logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></>,
  user: <><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>,
  link: <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>,
  collapse: <><polyline points="7 20 12 15 17 20" /><polyline points="7 4 12 9 17 4" /></>,
  expand: <><polyline points="7 15 12 20 17 15" /><polyline points="7 9 12 4 17 9" /></>,
  command: <path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z" />,
  target: <><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="2" /></>,
  message: <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
  code: <><polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" /></>,
  keyboard: <><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M10 13h4M7 16h10" /></>,
  list: <><line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" /></>,
  // VS Code-style layout toggles and title bar (2026-12)
  layoutSidebarLeft: <><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="9" y1="4" x2="9" y2="20" /></>,
  layoutSidebarRight: <><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="15" y1="4" x2="15" y2="20" /></>,
  layoutPanel: <><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="3" y1="14" x2="21" y2="14" /></>,
  tabs: <><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="3" y1="9" x2="21" y2="9" /><line x1="10" y1="4" x2="10" y2="9" /></>,
  arrowRight: <><line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" /></>,
  sync: <><path d="M21 12a9 9 0 0 1-15.3 6.4L3 16" /><path d="M3 12a9 9 0 0 1 15.3-6.4L21 8" /><polyline points="21 3 21 8 16 8" /><polyline points="3 21 3 16 8 16" /></>,
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></>,
  heart: <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z" />,
};

export function Icon({ name, size = 16, className = '', strokeWidth = 2, style }) {
  return (
    <svg
      className={`icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      {PATHS[name]}
    </svg>
  );
}

/** The arrow of something that folds: points right, and turns down while it's open. */
export function FoldArrow({ open, size = 12, className = '' }) {
  return <Icon name="chevronRight" size={size} className={`fold-arrow${open ? ' open' : ''} ${className}`} />;
}

export function Logo({ size = 56, tile = true }) {
  // Same burl as the app icon: wood grain in the commit graph's lane colors, a knot where it bends.
  const dot = (c, pad) => (
    <>
      <circle cx={c.x} cy={c.y} r={c.r + pad} fill="#1c1519" />
      <circle cx={c.x} cy={c.y} r={c.r} fill={c.color} />
    </>
  );
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="logo">
      {tile && (
        <>
          <defs>
            <linearGradient id="burl-bg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#3a2a22" />
              <stop offset=".55" stopColor="#21181a" />
              <stop offset="1" stopColor="#121116" />
            </linearGradient>
            <clipPath id="burl-clip">
              <rect width="64" height="64" rx="15" />
            </clipPath>
          </defs>
          <rect width="64" height="64" rx="15" fill="url(#burl-bg)" />
          <rect x="0.5" y="0.5" width="63" height="63" rx="14.5" fill="none" stroke="#fff" strokeOpacity="0.09" />
        </>
      )}
      <g clipPath={tile ? 'url(#burl-clip)' : undefined}>
        {MARK.rings.map((r, i) => (
          <path key={i} d={r.d} fill="none" stroke={r.color} strokeWidth={r.width} strokeLinecap="round" />
        ))}
        {dot(MARK.knot, 2)}
        {dot(MARK.heart, 1.6)}
      </g>
    </svg>
  );
}

/**
 * A picture from the web or the computer, `size` points square. It's asked for at that size
 * where the host can, holds its place while it loads, and isn't loaded until it's about to be
 * seen (`now` for one that's always in view).
 */
export function Picture({ src, size, now = false, className, onError, style }) {
  return (
    <img
      className={className}
      src={sizedPicture(src, size, window.devicePixelRatio || 2)}
      alt=""
      width={size}
      height={size}
      loading={now ? undefined : 'lazy'}
      decoding="async"
      draggable={false}
      style={style}
      onError={onError}
    />
  );
}

export function Avatar({ name, email, size = 28 }) {
  useAvatarVersion();
  const color = colorFor(email || name);
  const src = avatarUrl(email);
  if (src) {
    return (
      <img
        className="avatar photo"
        src={src}
        alt=""
        width={size}
        height={size}
        decoding="async"
        draggable={false}
        style={{ width: size, height: size, boxShadow: `0 0 0 2px ${color}` }}
        title={email ? `${name} <${email}>` : name}
      />
    );
  }
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: color, color: isLightColor(color) ? 'rgba(12, 14, 18, 0.88)' : '#ffffff' }}
      title={email ? `${name} <${email}>` : name}
    >
      {initials(name)}
    </span>
  );
}

export function StatusBadge({ status }) {
  const info = STATUS_INFO[status] || STATUS_INFO.M;
  return (
    <span className={`status-badge ${info.cls}`} title={info.label}>
      {info.glyph}
    </span>
  );
}

/**
 * A long branch or tag name cut in the middle, so names that begin alike stay
 * apart by their ends. `paint(part, offset)` draws each part (search matches).
 */
export function MidName({ text, keep = 10, paint = (s) => s }) {
  if (text.length < keep + 6) return paint(text, 0);
  let cut = text.length - keep;
  const c = text.charCodeAt(cut);
  if (c >= 0xdc00 && c <= 0xdfff) cut--; // never through the middle of an emoji
  return (
    <span className="mid-name">
      <span className="mid-head">{paint(text.slice(0, cut), 0)}</span>
      <span className="mid-tail">{paint(text.slice(cut), cut)}</span>
    </span>
  );
}

export function PathLabel({ path, origPath }) {
  const { dir, name } = splitPath(path);
  return (
    <span className="path-label" title={origPath ? `${origPath} → ${path}` : path}>
      <span className="path-name">{name}</span>
      {dir && <span className="path-dir">{dir.replace(/\/$/, '')}</span>}
    </span>
  );
}

/**
 * Drag handle between panes. `side` says which pane it sizes: 'left' (the pane
 * to its left grows when dragged right) or 'right'. Widths are computed from
 * where the drag started, so fast drags track the mouse exactly. Dragging well
 * past `min` folds the pane away (onCollapse(true)); double-click toggles.
 */
export function Resizer({ side = 'left', width, min, max, collapsed = false, onChange, onCollapse, title }) {
  const [dragging, setDragging] = useState(false);
  const onDown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = collapsed ? 0 : width;
    let isCollapsed = collapsed;
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const raw = side === 'left' ? startW + dx : startW - dx;
      if (onCollapse && raw < min * 0.55) {
        if (!isCollapsed) {
          isCollapsed = true;
          onCollapse(true);
        }
        return;
      }
      if (isCollapsed) {
        isCollapsed = false;
        onCollapse(false);
      }
      onChange(Math.max(min, Math.min(max, Math.round(raw))));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
      setDragging(false);
    };
    // body.resizing only holds the cursor; the highlight follows this handle's `dragging` class.
    document.body.classList.add('resizing');
    setDragging(true);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  return (
    <div
      className={`resizer ${side}${collapsed ? ' collapsed' : ''}${dragging ? ' dragging' : ''}`}
      onMouseDown={onDown}
      onDoubleClick={() => onCollapse && onCollapse(!collapsed)}
      title={title || (collapsed ? 'Drag or double-click to show' : 'Drag to resize · double-click to hide')}
    />
  );
}

export function Spinner({ size = 14 }) {
  return <span className="spinner" style={{ width: size, height: size }} />;
}
