import { useId, useState, type KeyboardEvent } from 'react';
import { FIELD, LABEL } from './AuthCard';

/** 비밀번호 칸: [보기]/[숨기기], Caps Lock이 켜져 있으면 바로 아래에 알려 줍니다. */
export function PasswordField({
  label,
  value,
  onChange,
  autoFocus,
  autoComplete = 'current-password',
}: {
  label: string;
  value: string;
  onChange(v: string): void;
  autoFocus?: boolean;
  autoComplete?: 'current-password' | 'new-password';
}) {
  const id = useId();
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const watchCaps = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState('CapsLock'));
  return (
    <div>
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={show ? 'text' : 'password'}
          className={`${FIELD} pr-20`}
          value={value}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={watchCaps}
          onKeyUp={watchCaps}
          onBlur={() => setCaps(false)}
        />
        <button type="button" className="absolute inset-y-0 right-0 px-4 text-sm font-medium text-blue-700 hover:underline" aria-label={`${label} ${show ? '숨기기' : '보기'}`} onClick={() => setShow((s) => !s)}>
          {show ? '숨기기' : '보기'}
        </button>
      </div>
      {caps ? (
        <p role="status" className="mt-1.5 text-sm font-medium text-amber-700">
          Caps Lock이 켜져 있습니다.
        </p>
      ) : null}
    </div>
  );
}
