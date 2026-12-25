'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import {
  extractTransparentSignaturePreview,
  TRANSPARENCY_CHECKERBOARD_STYLE,
} from '@/lib/image-compressor';

/**
 * Displays a live paper-free transparent preview of a student signature
 * over a subtle checkerboard transparency grid.
 *
 * When given a `data:image/...` URI (newly selected or rotated signature),
 * runs client-side local background subtraction for instant preview while
 * keeping server-side extraction strictly authoritative on submit.
 * When given an already-stored URL (e.g. `/api/assets/view/...`), renders
 * it directly over the checkerboard grid.
 */
export default function TransparentSignaturePreview({
  src,
  alt = 'Transparent signature preview',
  width = 224,
  height = 80,
  className = 'w-full h-full object-contain',
  showBadge = true,
  disableAutoRotate = false,
}) {
  const [derived, setDerived] = useState({ source: null, url: null, disableAutoRotate: false });

  const isDataUri = typeof src === 'string' && src.startsWith('data:image/');

  useEffect(() => {
    if (!src || src === 'REMOVE' || !isDataUri) return;

    let cancelled = false;
    extractTransparentSignaturePreview(src, { disableAutoRotate })
      .then((transparentUrl) => {
        if (!cancelled) setDerived({ source: src, url: transparentUrl, disableAutoRotate });
      })
      .catch(() => {
        if (!cancelled) setDerived({ source: src, url: src, disableAutoRotate });
      });

    return () => {
      cancelled = true;
    };
  }, [src, isDataUri, disableAutoRotate]);

  if (!src || src === 'REMOVE') return null;

  const displaySrc =
    isDataUri && derived.source === src && derived.disableAutoRotate === disableAutoRotate
      ? derived.url
      : src;

  return (
    <div
      className="relative w-full h-full flex items-center justify-center overflow-hidden rounded"
      style={TRANSPARENCY_CHECKERBOARD_STYLE}
    >
      <Image
        onError={(e) => {
          e.currentTarget.style.display = 'none';
        }}
        src={displaySrc}
        alt={alt}
        className={className}
        width={width}
        height={height}
        unoptimized
      />
      {showBadge && (
        <span className="pointer-events-none absolute bottom-0.5 right-1 rounded bg-slate-900/65 px-1.5 py-0.5 text-[9px] font-semibold tracking-wide text-white">
          Transparent Preview
        </span>
      )}
    </div>
  );
}
