/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: 'rgb(var(--color-canvas) / <alpha-value>)',
        surface: 'rgb(var(--color-surface) / <alpha-value>)',
        ink: {
          primary: 'rgb(var(--color-ink-primary) / <alpha-value>)',
          secondary: 'rgb(var(--color-ink-secondary) / <alpha-value>)',
          muted: 'rgb(var(--color-ink-muted) / <alpha-value>)',
        },
        brand: {
          teal: 'rgb(var(--color-brand-teal) / <alpha-value>)',
          'teal-light': 'rgb(var(--color-brand-teal-light) / <alpha-value>)',
          'teal-dark': 'rgb(var(--color-brand-teal-dark) / <alpha-value>)',
        },
        taken: {
          DEFAULT: 'rgb(var(--color-taken) / <alpha-value>)',
          bg: 'rgb(var(--color-taken-bg) / <alpha-value>)',
        },
        snooze: {
          DEFAULT: 'rgb(var(--color-snooze) / <alpha-value>)',
          text: 'rgb(var(--color-snooze-text) / <alpha-value>)',
          bg: 'rgb(var(--color-snooze-bg) / <alpha-value>)',
        },
        alert: {
          DEFAULT: 'rgb(var(--color-alert) / <alpha-value>)',
          bg: 'rgb(var(--color-alert-bg) / <alpha-value>)',
          chip: 'rgb(var(--color-alert-chip) / <alpha-value>)',
        },
        due: {
          DEFAULT: 'rgb(var(--color-due) / <alpha-value>)',
          bg: 'rgb(var(--color-due-bg) / <alpha-value>)',
        },
        pending: {
          DEFAULT: 'rgb(var(--color-pending) / <alpha-value>)',
          bg: 'rgb(var(--color-pending-bg) / <alpha-value>)',
        },
        focus: 'rgb(var(--color-focus) / <alpha-value>)',
      },
      minHeight: {
        touch: '2.75rem',
        'elderly-taken': '68px',
        'elderly-snooze': '52px',
      },
      minWidth: {
        touch: '2.75rem',
        'elderly-taken': '220px',
      },
      borderRadius: {
        card: '16px',
        btn: '12px',
      },
      keyframes: {
        'pulse-border': {
          '0%, 100%': { boxShadow: '0 0 0 0px rgba(17, 94, 89, 0.0)' },
          '50%': { boxShadow: '0 0 0 4px rgba(17, 94, 89, 0.25)' },
        },
      },
      animation: {
        'pulse-border': 'pulse-border 2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
