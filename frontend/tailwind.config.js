import plugin from 'tailwindcss/plugin';

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      screens: {
        // Каса, повний ПК-вигляд: ПК від 1280. Сенсорні 1280–1399 (Android 10",
        // iPad Pro горизонтально) — планшетний (компактний) вигляд, бо на їхній
        // висоті форма опинялась би під курсами за краєм екрана.
        desk: { raw: '(min-width: 1280px) and (pointer: fine), (min-width: 1400px)' },
        // Шапка каси в один рядок (з пошуком клієнта) — від 1150px (iPad горизонтально).
        hdr: '1150px',
        // Десктоп: шапка звільнилась (іконки) — ширший пошук клієнта. Після hdr, щоб перекривати його.
        wide: '1440px',
      },
    },
  },
  plugins: [
    // touch: — планшет/телефон: більші кнопки під палець, на ПК усе як було
    plugin(({ addVariant }) => addVariant('touch', '@media (pointer: coarse)')),
  ],
}
