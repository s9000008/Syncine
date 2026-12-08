/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./src/**/*.{html,js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#f0f7ff',
          100: '#e0effe',
          500: '#3b82f6',
          600: '#2563eb',
          700: '#1d4ed8',
        },
        sc: {
          bg: 'rgb(var(--sc-bg) / <alpha-value>)',
          surface: 'rgb(var(--sc-surface) / <alpha-value>)',
          'surface-2': 'rgb(var(--sc-surface-2) / <alpha-value>)',
          'surface-deep': 'rgb(var(--sc-surface-deep) / <alpha-value>)',
          border: 'rgb(var(--sc-border) / <alpha-value>)',
          'border-strong': 'rgb(var(--sc-border-strong) / <alpha-value>)',
          text: 'rgb(var(--sc-text) / <alpha-value>)',
          'text-muted': 'rgb(var(--sc-text-muted) / <alpha-value>)',
          'text-subtle': 'rgb(var(--sc-text-subtle) / <alpha-value>)',
          accent: 'rgb(var(--sc-accent) / <alpha-value>)',
          'accent-hover': 'rgb(var(--sc-accent-hover) / <alpha-value>)',
          'accent-soft': 'rgb(var(--sc-accent-soft) / <alpha-value>)',
          'accent-text': 'rgb(var(--sc-accent-text) / <alpha-value>)',
          'accent-2': 'rgb(var(--sc-accent-2) / <alpha-value>)',
        }
      }
    },
  },
  plugins: [],
}
