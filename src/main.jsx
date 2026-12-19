import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import AppErrorBoundary from "./components/AppErrorBoundary";
import DeveloperApp from "./components/DeveloperApp";
import "./styles.css";

const isDeveloper = () => location.hash.startsWith("#/developer");

// Кабінет розробника — окремий застосунок із власним входом.
function Root() {
  const [developer, setDeveloper] = useState(isDeveloper);
  useEffect(() => {
    const update = () => setDeveloper(isDeveloper());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return developer ? <DeveloperApp /> : <App />;
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <AppErrorBoundary><Root /></AppErrorBoundary>
  </React.StrictMode>,
);
