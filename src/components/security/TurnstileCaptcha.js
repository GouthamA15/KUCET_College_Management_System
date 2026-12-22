'use client';

import { useRef, useState, useImperativeHandle, forwardRef } from 'react';
import { Turnstile } from '@marsidev/react-turnstile';
import { AlertTriangle, RefreshCw } from 'lucide-react';

/**
 * Reusable Cloudflare Turnstile CAPTCHA widget.
 * - Client component only; renders safely without SSR/hydration mismatches.
 * - Exposes `reset()` via ref to clear stale/expired/rejected tokens.
 * - Displays a safe message when siteKey is missing or script loading fails.
 */
const TurnstileCaptcha = forwardRef(function TurnstileCaptcha(
  {
    siteKey,
    action = 'notice_board_attendance',
    onVerify,
    onExpire,
    onError,
    disabled = false,
  },
  ref
) {
  const turnstileRef = useRef(null);
  const [widgetError, setWidgetError] = useState(null);
  const [loadKey, setLoadKey] = useState(0);

  const resetWidget = () => {
    setWidgetError(null);
    if (turnstileRef.current && typeof turnstileRef.current.reset === 'function') {
      try {
        turnstileRef.current.reset();
      } catch {
        setLoadKey((k) => k + 1);
      }
    } else {
      setLoadKey((k) => k + 1);
    }
  };

  useImperativeHandle(ref, () => ({
    reset: resetWidget,
  }));

  if (!siteKey || typeof siteKey !== 'string' || !siteKey.trim()) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 flex items-start gap-2.5 max-w-md mx-auto text-left">
        <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-amber-600" />
        <div>
          <p className="font-semibold">Verification temporarily unavailable</p>
          <p className="text-xs mt-0.5">
            Security verification is not configured right now. Please try again in a few minutes.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-3">
      <div className={disabled ? 'opacity-60 pointer-events-none' : ''}>
        <Turnstile
          key={loadKey}
          ref={turnstileRef}
          siteKey={siteKey.trim()}
          options={{
            action,
            theme: 'light',
            size: 'normal',
          }}
          onSuccess={(token) => {
            setWidgetError(null);
            if (typeof onVerify === 'function') onVerify(token);
          }}
          onExpire={() => {
            if (typeof onExpire === 'function') onExpire();
          }}
          onError={(err) => {
            setWidgetError('Security verification could not load. Please retry.');
            if (typeof onError === 'function') onError(err);
          }}
          onTimeout={() => {
            setWidgetError('Verification timed out. Please retry.');
            if (typeof onExpire === 'function') onExpire();
          }}
        />
      </div>

      {widgetError && (
        <div className="flex items-center gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-1.5">
          <span>{widgetError}</span>
          <button
            type="button"
            onClick={resetWidget}
            className="inline-flex items-center gap-1 font-semibold text-[#0b3578] hover:underline cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            Retry
          </button>
        </div>
      )}
    </div>
  );
});

export default TurnstileCaptcha;
