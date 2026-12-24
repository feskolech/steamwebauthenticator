import type { Config } from 'tailwindcss';
import forms from '@tailwindcss/forms';

const token = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

// Colours live in src/styles/index.css as CSS variables, so components never need `dark:` variants.
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: token('bg'),
        panel: token('panel'),
        panel2: token('panel2'),
        raise: token('raise'),
        line: token('line'),
        line2: token('line2'),
        ink: token('ink'),
        ink2: token('ink2'),
        mute: token('mute'),
        ok: token('ok'),
        warn: token('warn'),
        bad: token('bad'),
        info: token('info'),
        'on-ink': token('on-ink'),
        'on-status': token('on-status')
      },
      fontFamily: {
        sans: ['"IBM Plex Sans"', 'system-ui', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'monospace']
      }
    }
  },
  plugins: [forms({ strategy: 'class' })]
} satisfies Config;
