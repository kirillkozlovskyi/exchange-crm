import plugin from 'tailwindcss/plugin';

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      screens: {
        // Каса «список + форма поруч»: ПК від 1280. Сенсорні 1280–1399 (Android 10",
        // iPad Pro горизонтально) — планшетний вигляд, бо на їхній висоті форма
        // опинялась би під курсами за краєм екрана.
        desk: { raw: '(min-width: 1280px) and (pointer: fine), (min-width: 1400px)' },
      },
    },
  },
  plugins: [
    // touch: — планшет/телефон: більші кнопки під палець, на ПК усе як було
    plugin(({ addVariant }) => addVariant('touch', '@media (pointer: coarse)')),
  ],
}
