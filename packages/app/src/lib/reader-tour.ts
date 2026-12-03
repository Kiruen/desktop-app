import { driver } from "driver.js";
import "driver.js/dist/driver.css";
import i18n from "@app/core/i18n";

const READER_TOUR_SEEN_KEY = "app-reader-tour-seen";

export function hasSeenReaderTour(): boolean {
  return localStorage.getItem(READER_TOUR_SEEN_KEY) === "true";
}

export function markReaderTourSeen(): void {
  localStorage.setItem(READER_TOUR_SEEN_KEY, "true");
}

export function resetReaderTour(): void {
  localStorage.removeItem(READER_TOUR_SEEN_KEY);
}

export function startReaderTour() {
  const d = driver({
    showProgress: true,
    animate: true,
    overlayColor: "rgba(0, 0, 0, 0.6)",
    stagePadding: 0,
    stageRadius: 8,
    nextBtnText: i18n.t("tour.next", "Next"),
    prevBtnText: i18n.t("tour.prev", "Previous"),
    doneBtnText: i18n.t("tour.done", "Got it"),
    progressText: i18n.t("tour.progress", "{{current}} / {{total}}"),
    onDestroyed: () => {
      markReaderTourSeen();
    },
    steps: [
      {
        element: "#reader-zone-toolbar",
        popover: {
          title: i18n.t("readerTour.toolbar.title", "Toggle Toolbar"),
          description: i18n.t(
            "readerTour.toolbar.desc",
            "Click or tap the center area to show/hide the toolbar. You can also hover at the top/bottom edge.",
          ),
          side: "bottom",
          align: "center",
        },
      },
    ],
  });

  d.drive();
}
