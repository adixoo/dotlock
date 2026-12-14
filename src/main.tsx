import React from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "motion/react";
import "./index.css";
import { Toaster } from "@/components/ui/toast";
import App from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      <Toaster>
        <App />
      </Toaster>
    </MotionConfig>
  </React.StrictMode>,
);
