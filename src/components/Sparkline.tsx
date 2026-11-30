"use client";

import { motion, useInView } from "framer-motion";
import { useRef, useEffect, useState, useId } from "react";

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(query);
    setMatches(media.matches);
    const listener = (e: MediaQueryListEvent) => setMatches(e.matches);
    
    if (media.addEventListener) {
      media.addEventListener("change", listener);
      return () => media.removeEventListener("change", listener);
    } else {
      media.addListener(listener);
      return () => media.removeListener(listener);
    }
  }, [query]);
  return matches;
}

const generatePath = (data: number[], width: number, height: number) => {
  if (data.length <= 1) {
    const y = height / 2;
    return `M 0 ${y} L ${width} ${y}`;
  }
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const padding = height * 0.15;
  const usableHeight = height - padding * 2;
  
  return data.map((val, i) => {
    const x = (i / (data.length - 1)) * width;
    const y = padding + usableHeight - ((val - min) / range) * usableHeight;
    return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
  }).join(' ');
};

const generateAreaPath = (data: number[], width: number, height: number) => {
  const path = generatePath(data, width, height);
  return `${path} L ${width} ${height} L 0 ${height} Z`;
};

export default function Sparkline({ data, isUp, width = 400, height = 120 }: { data: number[], isUp: boolean, width?: number, height?: number }) {
  const ref = useRef(null);
  const isInView = useInView(ref, { once: true, margin: "0px" });
  const isMobile = useMediaQuery('(max-width: 768px)');
  const reactId = useId();

  if (!data || data.length === 0) {
    if (width <= 160 || height <= 50) {
      return (
        <div
          style={{ height }}
          className="w-full flex items-center justify-end"
          aria-label="No historical data"
        >
          <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
            <line
              x1="4"
              y1={height / 2}
              x2={width - 4}
              y2={height / 2}
              stroke="rgba(161, 161, 170, 0.25)"
              strokeWidth="1.25"
              strokeDasharray="3 3"
            />
          </svg>
        </div>
      );
    }
    return (
      <div style={{ height }} className="w-full flex items-center justify-center">
        <span className="text-[10px] font-mono uppercase tracking-widest text-zinc-600 whitespace-nowrap">
          No historical data
        </span>
      </div>
    );
  }

  const color = isUp ? "#10b981" : "#f43f5e"; // emerald-500 or rose-500
  const path = generatePath(data, width, height);
  const areaPath = generateAreaPath(data, width, height);
  const filterId = `glow-${isUp ? 'up' : 'down'}-${reactId}`;

  return (
    <div ref={ref} style={{ height }} className="w-full relative opacity-60 group-hover:opacity-100 transition-opacity duration-500">
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="overflow-visible">
        <defs>
          <filter id={filterId} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feComposite in="SourceGraphic" in2="blur" operator="over" />
          </filter>
          <linearGradient id={`area-${filterId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.2" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        
        {/* Area Fill */}
        {isInView && (
          <motion.path
            d={areaPath}
            fill={`url(#area-${filterId})`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 1.5, delay: 0.2 }}
          />
        )}
        
        {/* Glow effect path */}
        {isInView && (
          <motion.path
            d={path}
            fill="none"
            stroke={color}
            strokeWidth="2"
            filter={`url(#${filterId})`}
            className="opacity-40"
            initial={{ pathLength: isMobile ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.4 }}
            transition={{ duration: 1.5, ease: "easeOut", delay: 0.2 }}
          />
        )}
        
        {/* Main sharp path */}
        {isInView && (
          <motion.path
            d={path}
            fill="none"
            stroke={color}
            strokeWidth="2"
            initial={{ pathLength: isMobile ? 1 : 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 1.5, ease: "easeOut", delay: 0.2 }}
          />
        )}
      </svg>
    </div>
  );
}
