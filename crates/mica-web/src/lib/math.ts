const MATH_REPLACEMENTS: [RegExp, string][] = [
  [/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)"],
  [/\\sqrt\{([^{}]+)\}/g, "√($1)"],
  [/\\alpha\b/g, "α"],
  [/\\beta\b/g, "β"],
  [/\\gamma\b/g, "γ"],
  [/\\delta\b/g, "δ"],
  [/\\theta\b/g, "θ"],
  [/\\lambda\b/g, "λ"],
  [/\\mu\b/g, "μ"],
  [/\\pi\b/g, "π"],
  [/\\sigma\b/g, "σ"],
  [/\\omega\b/g, "ω"],
  [/\\sum\b/g, "∑"],
  [/\\prod\b/g, "∏"],
  [/\\int\b/g, "∫"],
  [/\\infty\b/g, "∞"],
  [/\\pm\b/g, "±"],
  [/\\times\b/g, "×"],
  [/\\cdot\b/g, "·"],
  [/\\le\b|\\leq\b/g, "≤"],
  [/\\ge\b|\\geq\b/g, "≥"],
  [/\\ne\b|\\neq\b/g, "≠"],
  [/\\approx\b/g, "≈"],
  [/\\to\b|\\rightarrow\b/g, "→"],
  [/\\left\b|\\right\b/g, ""],
];

const SUPERSCRIPT: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  n: "ⁿ",
  i: "ⁱ",
  x: "ˣ",
};

export function formatMath(source: string): string {
  let out = source.trim();
  for (const [pattern, replacement] of MATH_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  out = out.replace(/\^\{([^{}]+)\}|\^([0-9nix])/g, (_match, braced, single) => {
    const text = String(braced ?? single ?? "");
    const converted = [...text].map((ch) => SUPERSCRIPT[ch] ?? ch).join("");
    return converted === text ? `^${text}` : converted;
  });
  out = out.replace(/[{}]/g, "");
  return out.trim();
}

