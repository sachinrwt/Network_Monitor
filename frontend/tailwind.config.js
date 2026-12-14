/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: "#155EEF",
          hover: "#124EC9",
        },
        app: {
          bg: "#F5F7FA",
          surface: "#FFFFFF",
          text: "#172B4D",
          muted: "#667085",
          border: "#D0D5DD",
        },
        status: {
          success: "#12B76A",
          warning: "#F79009",
          danger: "#F04438",
          info: "#2E90FA",
        },
      },
    },
  },
  plugins: [],
};
