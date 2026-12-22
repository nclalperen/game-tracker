/** Colours come from the tokens in src/index.css, so light and dark never need separate classes. */
const token = (name: string) => `var(--color-${name})`;

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        page: token('bg'),
        side: token('side'),
        fill: token('fill'),
        line: token('border'),
        ink: token('text'),
        muted: token('text-muted'),
        accent: token('accent'),
        danger: token('danger'),
      },
    },
  },
  plugins: [],
};
