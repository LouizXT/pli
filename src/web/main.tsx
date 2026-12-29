import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { bootMain } from "./gate.ts";
import "./styles.css";

const root = document.getElementById("root");
bootMain({ location, root, doc: document, start: () => root && createRoot(root).render(<App />) });
