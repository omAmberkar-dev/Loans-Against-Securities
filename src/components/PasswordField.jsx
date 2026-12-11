import React, { useState } from "react";
import { Eye, EyeOff } from "lucide-react";

/* A password box with an eye button: shows or hides what is typed. Its styles are .password-field and .password-eye. */
export function PasswordField({ value, onChange, disabled, ...props }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="password-field">
      <input {...props} type={shown ? "text" : "password"} value={value} disabled={disabled} onChange={onChange} />
      <button
        type="button"
        className="password-eye"
        aria-label={shown ? "Hide password" : "Show password"}
        aria-pressed={shown}
        onClick={() => setShown((s) => !s)}
        disabled={disabled}
      >
        {shown ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
      </button>
    </div>
  );
}
