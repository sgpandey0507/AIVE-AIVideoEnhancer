/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        dark: {
          900: '#0b0f17',
          800: '#111827',
          700: '#1f2937',
          600: '#374151',
        },
        accent: {
          500: '#3b82f6',
          600: '#2563eb',
          glow: '#60a5fa',
        }
      }
    },
  },
  plugins: [],
}

