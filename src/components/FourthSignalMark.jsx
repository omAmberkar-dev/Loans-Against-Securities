/*
 * The Fourth Signal mark, drawn exactly as the Customer Onboarding portal draws it (and its favicon), so the same
 * artwork shows in every product. It fills the box its parent gives it; the colours are fixed and read on both themes.
 */
export default function FourthSignalMark({ className = "" }) {
  return (
    <svg className={className} viewBox="12 28 186 279" aria-hidden="true" focusable="false">
      <rect x="12" y="28" width="186" height="62" rx="31" fill="#c72027" />
      <circle cx="43" cy="59" r="31" fill="#941a1d" />
      <rect x="12" y="100" width="134" height="62" rx="31" fill="#f0b319" />
      <circle cx="43" cy="131" r="31" fill="#ce9b2c" />
      <rect x="12" y="173" width="95" height="62" rx="31" fill="#148842" />
      <circle cx="43" cy="204" r="31" fill="#13592e" />
      <circle cx="43" cy="276" r="31" fill="#828286" />
    </svg>
  );
}
