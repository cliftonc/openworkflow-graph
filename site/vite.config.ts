import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // relative asset paths, so the build works under any host or sub-path
  base: "./",
  resolve: {
    // the library is linked from `..`; make its React imports use ours
    dedupe: ["react", "react-dom", "@xyflow/react"],
  },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
});
