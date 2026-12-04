import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, proxy API calls to the backend (python -m ai_server_monitor on :8080).
export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          // The script editor (CodeMirror with its parts) is one large library, loaded only by the pages that edit or
          // compare scripts: it goes in chunks of its own, cut along packages: the Lezer parsers (which import nothing
          // of CodeMirror) and the rest. Not cut by size (`maxSize`): that split modules that import each other, and a
          // piece ran before the classes it extends ("Class extends value undefined").
          groups: [
            { name: "lezer", test: /node_modules[\\/]@lezer[\\/]/ },
            {
              name: "codemirror",
              test: /node_modules[\\/](@codemirror|@uiw|@marijn|codemirror|react-codemirror-merge|style-mod|w3c-keyname|crelt)[\\/]/,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": "http://localhost:8080",
      "/healthz": "http://localhost:8080",
      "/oauth": "http://localhost:8080",
    },
  },
});
