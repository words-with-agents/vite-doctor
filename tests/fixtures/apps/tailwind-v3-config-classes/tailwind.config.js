/** @type {import('tailwindcss').Config} */
export default {
  content: ["index.html", "./src/**/*.vue"],
  theme: {
    extend: {
      ...require("brand-theme"),
      keyframes: {
        wiggle: {
          "0%, 100%": { transform: "translateX(-5px)" },
          "50%": { transform: "translateX(5px)" },
        },
      },
      animation: { wiggle: "wiggle 250ms ease-in-out" },
    },
  },
  plugins: [
    function ({ addComponents }) {
      addComponents({
        ".hide-scrollbar": { "&::-webkit-scrollbar": { display: "none" } },
      });
    },
  ],
};
