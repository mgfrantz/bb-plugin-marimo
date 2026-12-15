import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { MarimoOpenRequestListener } from "./src/ui/MarimoOpenRequestListener.js";

const MarimoPage = experimental_lazy(() =>
  import("./src/ui/MarimoPage.js").then((module) => ({
    default: module.MarimoPage,
  })),
);

const MarimoFileOpener = experimental_lazy(() =>
  import("./src/ui/MarimoFileOpener.js").then((module) => ({
    default: module.MarimoFileOpener,
  })),
);

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "marimo",
    title: "Marimo",
    icon: "BookOpen",
    path: "marimo",
    component: MarimoPage,
  });

  app.slots.fileOpener({
    id: "marimo-python",
    title: "Marimo notebook",
    extensions: ["py"],
    component: MarimoFileOpener,
  });

  app.slots.experimental_appOverlay({
    id: "marimo-open-request",
    component: MarimoOpenRequestListener,
  });
});
