
import React, { useEffect, useRef } from 'react';

interface WaveformProps {
  isActive: boolean;
  level: number; // 0 to 1
  color?: string;
}

const Waveform: React.FC<WaveformProps> = ({ isActive, level, color = '#ef4444' }) => {
  const bars = 12;
  return (
    <div className="flex items-end justify-center gap-1 h-12 w-full">
      {Array.from({ length: bars }).map((_, i) => {
        const height = isActive ? Math.max(10, (level * 100 * Math.random()) + (Math.sin(i * 0.5) * 20)) : 4;
        return (
          <div
            key={i}
            className="w-1.5 rounded-full transition-all duration-75"
            style={{
              height: `${height}%`,
              backgroundColor: color,
              opacity: isActive ? 1 : 0.3
            }}
          />
        );
      })}
    </div>
  );
};

export default Waveform;
