import { useEffect, useRef, useState } from 'react';
import { moveTo } from './listKeys.js';

/** Keeps the arrows working from the field above a list: { at, setAt, onKeyDown, listRef }. */
export function useFieldList(count, onEnter) {
  const [at, setAt] = useState(0);
  const listRef = useRef(null);
  const onKeyDown = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent?.isComposing) return;
    const to = e.key === 'Home' || e.key === 'End' ? null : moveTo(e.key, at, count);
    if (to != null) {
      e.preventDefault();
      setAt(to);
    } else if (e.key === 'Enter' && count) {
      e.preventDefault();
      onEnter(Math.min(at, count - 1));
    }
  };
  useEffect(() => {
    listRef.current?.querySelector('.rl-row.on')?.scrollIntoView({ block: 'nearest' });
  }, [at]);
  return { at: Math.min(at, Math.max(0, count - 1)), setAt, onKeyDown, listRef };
}
