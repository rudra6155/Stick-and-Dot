"use client";
import { useState, useEffect, useRef } from 'react';

/**
 * Animates a number toward `target`. The first value counts up from 0; every
 * later change animates from the value currently shown, so a live price
 * update moves 351.10 -> 351.40 instead of dropping to 0 and climbing back.
 */
export function useCountUp(target: number, duration: number = 800) {
  const [count, setCount] = useState(0);
  const frameRef = useRef<number>(0);
  const shownRef = useRef(0);

  useEffect(() => {
    if (!Number.isFinite(target)) {
      shownRef.current = 0;
      setCount(0);
      return;
    }
    const from = shownRef.current;
    if (duration <= 0 || from === target) {
      shownRef.current = target;
      setCount(target);
      return;
    }
    let start: number | null = null;
    const animate = (timestamp: number) => {
      if (start === null) start = timestamp;
      const pct = Math.min((timestamp - start) / duration, 1);
      const ease = pct === 1 ? 1 : 1 - Math.pow(2, -10 * pct); // easeOutExpo
      const value = from + (target - from) * ease;
      shownRef.current = value;
      setCount(value);
      if (pct < 1) frameRef.current = requestAnimationFrame(animate);
    };
    frameRef.current = requestAnimationFrame(animate);
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    };
  }, [target, duration]);

  return count;
}
