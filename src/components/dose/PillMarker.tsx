/**
 * PillMarker — geometric pill SVG matching medication color + shape.
 *
 * Renders a 48×48px accessible icon for round, capsule, oval, or square pills.
 * Color is derived from the medication's `color` field (hex string).
 */

import type { PillShape } from '../../types/firestore';

interface PillMarkerProps {
  color?: string;
  shape?: PillShape;
  name: string;
  dosage: string;
  size?: number;
}

export function PillMarker({ color = '#0D9488', shape = 'round', name, dosage, size = 48 }: PillMarkerProps) {
  const isPillShape =
    shape === 'round' || shape === 'capsule' || shape === 'oval' || shape === 'square';
  const label = isPillShape
    ? `${color} ${shape}-shaped pill – ${name} ${dosage}`
    : `${color} ${shape} – ${name} ${dosage}`;

  if (shape === 'drops') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-label={label} role="img" focusable="false">
        <path
          d="M24 6C24 6 11 21 11 30a13 13 0 0 0 26 0c0-9-13-24-13-24z"
          fill={color}
          opacity="0.9"
        />
        <path
          d="M18 31a6 6 0 0 0 6 6"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="2"
          strokeLinecap="round"
          opacity="0.7"
        />
      </svg>
    );
  }

  if (shape === 'syrup') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-label={label} role="img" focusable="false">
        <rect x="18" y="6" width="12" height="6" rx="2" fill={color} opacity="0.7" />
        <rect x="13" y="14" width="22" height="28" rx="5" fill={color} opacity="0.9" />
        <rect x="17" y="22" width="14" height="10" rx="2" fill="#FFFFFF" opacity="0.65" />
      </svg>
    );
  }

  if (shape === 'inhaler') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-label={label} role="img" focusable="false">
        <path
          d="M18 8h12v18l8 4v8H22a6 6 0 0 1-6-6V8z"
          fill={color}
          opacity="0.9"
        />
        <rect x="20" y="12" width="8" height="10" rx="2" fill="#FFFFFF" opacity="0.5" />
      </svg>
    );
  }

  if (shape === 'injection') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-label={label} role="img" focusable="false">
        <line x1="34" y1="14" x2="42" y2="6" stroke={color} strokeWidth="2.5" strokeLinecap="round" />
        <rect
          x="14"
          y="16"
          width="18"
          height="10"
          rx="2"
          transform="rotate(-45 23 21)"
          fill={color}
          opacity="0.9"
        />
        <line x1="8" y1="40" x2="15" y2="33" stroke={color} strokeWidth="3" strokeLinecap="round" />
      </svg>
    );
  }

  if (shape === 'cream') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-label={label} role="img" focusable="false">
        <path d="M16 10h16l-2 26H18L16 10z" fill={color} opacity="0.9" />
        <rect x="20" y="36" width="8" height="6" rx="1.5" fill={color} opacity="0.7" />
        <line x1="19" y1="20" x2="29" y2="20" stroke="#FFFFFF" strokeWidth="2" opacity="0.65" />
      </svg>
    );
  }

  if (shape === 'capsule') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        aria-label={label}
        role="img"
        focusable="false"
      >
        <rect x="4" y="12" width="40" height="24" rx="12" fill={color} opacity="0.9" />
        <rect x="4" y="12" width="20" height="24" rx="12" fill="#FFFFFF" opacity="0.4" />
        <rect x="4" y="12" width="40" height="24" rx="12" fill="none" stroke={color} strokeWidth="1.5" />
      </svg>
    );
  }

  if (shape === 'oval') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-label={label} role="img" focusable="false">
        <ellipse cx="24" cy="24" rx="20" ry="13" fill={color} opacity="0.9" />
        <ellipse cx="24" cy="24" rx="20" ry="13" fill="none" stroke={color} strokeWidth="1.5" />
        <line x1="4" y1="24" x2="44" y2="24" stroke="#FFFFFF" strokeWidth="1" opacity="0.5" />
      </svg>
    );
  }

  if (shape === 'square') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-label={label} role="img" focusable="false">
        <rect x="6" y="6" width="36" height="36" rx="6" fill={color} opacity="0.9" />
        <line x1="6" y1="24" x2="42" y2="24" stroke="#FFFFFF" strokeWidth="1.5" opacity="0.5" />
        <line x1="24" y1="6" x2="24" y2="42" stroke="#FFFFFF" strokeWidth="1.5" opacity="0.5" />
      </svg>
    );
  }

  // Default: round tablet
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-label={label} role="img" focusable="false">
      <circle cx="24" cy="24" r="20" fill={color} opacity="0.9" />
      <line x1="4" y1="24" x2="44" y2="24" stroke="#FFFFFF" strokeWidth="1.5" opacity="0.5" />
    </svg>
  );
}

export default PillMarker;
