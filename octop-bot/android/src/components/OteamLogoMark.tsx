export function OteamLogoMark({ size = 40 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 100"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="otm_ice" x1="0" x2="1" y1=".7" y2=".4">
          <stop stopColor="#1537c6" />
          <stop offset=".47" stopColor="#2168ff" />
          <stop offset="1" stopColor="#32d3ff" />
        </linearGradient>
        <linearGradient id="otm_blue" x1="0" x2="1" y1=".9" y2=".34">
          <stop stopColor="#3110a9" />
          <stop offset=".48" stopColor="#5141eb" />
          <stop offset="1" stopColor="#449dff" />
        </linearGradient>
        <linearGradient id="otm_violet" x1=".12" x2="1" y1=".9" y2=".5">
          <stop stopColor="#3520bb" />
          <stop offset=".45" stopColor="#753df4" />
          <stop offset="1" stopColor="#b096ff" />
        </linearGradient>
        <path
          id="otm_arc"
          d="M50 2A48 48 0 0 1 91.569 74C107.569 46.287 76.185 29.063 64.539 28.445A26 26 0 0 0 24.063 48.186C18.776 37.792 18 2 50 2Z"
        />
      </defs>
      <circle
        cx="50"
        cy="50"
        r="37"
        stroke="#4f46e5"
        strokeWidth="21"
        fill="none"
      />
      <use href="#otm_arc" transform="rotate(-75 50 50)" fill="url(#otm_ice)" />
      <use href="#otm_arc" transform="rotate(45 50 50)" fill="url(#otm_blue)" />
      <use
        href="#otm_arc"
        transform="rotate(165 50 50)"
        fill="url(#otm_violet)"
      />
      <path
        d="M50 33.5Q52.5 47 66.5 50Q52.5 53 50 66.5Q47.5 53 33.5 50Q47.5 47 50 33.5Z"
        fill="url(#otm_blue)"
      />
    </svg>
  );
}
