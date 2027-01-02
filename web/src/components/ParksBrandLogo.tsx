import React from 'react';

interface ParksBrandLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  version?: string;
  compactWordmark?: boolean;
  className?: string;
}

const MARK_SIZE: Record<NonNullable<ParksBrandLogoProps['size']>, string> = {
  xs: 'w-5 h-5',
  sm: 'w-6 h-6',
  md: 'w-8 h-8',
  lg: 'w-14 h-14'
};

const WORDMARK_SIZE: Record<NonNullable<ParksBrandLogoProps['size']>, string> = {
  xs: 'text-[11px]',
  sm: 'text-[13px]',
  md: 'text-[15px]',
  lg: 'text-[20px]'
};

/**
 * Official standalone ParksNM brand mark (copper P>_ with optical traces).
 * Renders a single unified emblem to guarantee zero duplicate-logo glitches across breakpoints & themes.
 */
export const ParksBrandLogo: React.FC<ParksBrandLogoProps> = ({
  size = 'sm',
  showWordmark = true,
  version,
  compactWordmark = false,
  className = ''
}) => {
  return (
    <span className={`inline-flex items-center gap-1.5 shrink-0 select-none ${className}`}>
      <img
        src="/parksnm-mark.png"
        alt="ParksNM"
        draggable={false}
        className={`${MARK_SIZE[size]} object-contain shrink-0 pnm-brand-mark`}
      />
      {showWordmark && (
        <span
          className={`pnm-brand-title font-bold tracking-tight whitespace-nowrap ${WORDMARK_SIZE[size]} ${
            compactWordmark ? 'hidden sm:inline' : 'inline'
          }`}
          style={{ color: 'var(--pnm-text-primary)' }}
        >
          Parks<span style={{ color: 'var(--pnm-accent)' }}>NM</span>
        </span>
      )}
      {version && (
        <span
          className="hidden xl:inline font-mono pnm-num text-[9px] px-1.5 py-0.5 rounded border whitespace-nowrap"
          style={{
            backgroundColor: 'var(--pnm-bg-elevated)',
            borderColor: 'var(--pnm-border-default)',
            color: 'var(--pnm-text-muted)'
          }}
        >
          {version}
        </span>
      )}
    </span>
  );
};
