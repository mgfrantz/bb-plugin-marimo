import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { MarimoOpenRequestListener } from "./src/ui/MarimoOpenRequestListener.js";
import { NOTEBOOK_TAB } from "./src/ui/notebook-tab.js";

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

const MarimoThreadTab = experimental_lazy(() =>
  import("./src/ui/MarimoThreadTab.js").then((module) => ({
    default: module.MarimoThreadTab,
  })),
);

const MarimoThreadOpenListener = experimental_lazy(() =>
  import("./src/ui/MarimoThreadOpenListener.js").then((module) => ({
    default: module.MarimoThreadOpenListener,
  })),
);

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "marimo",
    title: "Marimo",
    icon: "marimo/notebook",
    path: "marimo",
    component: MarimoPage,
  });

  app.slots.experimental_tab({
    context: NOTEBOOK_TAB.context,
    availability: NOTEBOOK_TAB.availability,
    id: NOTEBOOK_TAB.id,
    title: "Marimo",
    tooltip: "Marimo notebooks",
    icon: "marimo/notebook",
    component: MarimoThreadTab,
    layout: "flush",
  });

  app.slots.experimental_threadHeaderRow({
    id: "marimo-open-request-listener",
    component: MarimoThreadOpenListener,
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
