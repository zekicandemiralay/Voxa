/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#0a0f1a',
        panel: '#111827',
        raised: '#1b2536',
        edge: '#273349',
        accent: '#22d3ee',
      },
    },
  },
  plugins: [],
};
