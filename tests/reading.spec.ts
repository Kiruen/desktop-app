import { expect, test, type Page } from "@playwright/test";
import { installDesktopFixture, spokenStory, summary } from "./desktop-fixture";
import { firstPage, secondPage, pdfTitle } from "./pdf-fixture";

type SpeechFixture = {
  utterances: string[];
  controls: string[];
};
type FixtureWindow = Window & { __fixtureSpeech: SpeechFixture };

const title = (page: Page, name: string) => page.getByTitle(name, { exact: true }).filter({ visible: true });

async function renderedPdfPage(page: Page, text: string) {
  await expect.poll(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith("blob:")) continue;
      const rendered = await frame.evaluate((expected) => {
        const textLayer = document.querySelector(".textLayer");
        const canvas = document.querySelector("canvas");
        if (!textLayer?.textContent?.includes(expected) || !canvas?.width || !canvas.height) return false;
        // The fixture draws text in the top quarter. Assert there are actual
        // non-white opaque pixels, in addition to the extractable text layer.
        const pixels = canvas.getContext("2d")?.getImageData(
          0, 0, canvas.width, Math.floor(canvas.height / 4),
        ).data;
        return pixels?.some((pixel, index) =>
          index % 4 === 0 && pixel < 200 && pixels[index + 3] > 0,
        );
      }, text).catch(() => false);
      if (rendered) return true;
    }
    return false;
  }, { message: "PDF canvas and text layer for " + text }).toBe(true);
}

async function uploadAndOpen(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Import PDF", exact: true }).click();
  await page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first().click();
  await renderedPdfPage(page, firstPage);
}

function spoken(page: Page) {
  return page.evaluate(() => (window as FixtureWindow).__fixtureSpeech.utterances);
}

function speechControls(page: Page) {
  return page.evaluate(() => (window as FixtureWindow).__fixtureSpeech.controls);
}

test("imports a real PDF, renders and zooms it, follows its outline, and restores progress", async ({ page }) => {
  const desktop = await installDesktopFixture(page);
  try {
    await uploadAndOpen(page);
    await expect.poll(() => desktop.books()).toHaveLength(1);
    await expect(page.getByText("1 / 3", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect.poll(() => desktop.books()[0]?.current_cfi).toEqual(expect.any(String));
    const firstCfi = desktop.books()[0].current_cfi;
    const firstProgress = Number(desktop.books()[0].progress);

    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await expect(page.getByText("110%", { exact: true }).filter({ visible: true })).toBeVisible();
    await page.getByRole("button", { name: "Reset zoom", exact: true }).click();
    await expect(page.getByText("100%", { exact: true }).filter({ visible: true })).toBeVisible();

    await title(page, "Table of Contents").click();
    await page.getByText("Lighthouse", { exact: true }).filter({ visible: true }).click();
    await renderedPdfPage(page, secondPage);
    await expect(page.getByText("2 / 3", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect.poll(() => Number(desktop.books()[0]?.progress)).toBeGreaterThan(firstProgress);
    await expect.poll(() => desktop.books()[0]?.current_cfi).not.toEqual(firstCfi);

    await page.reload();
    const reopenedPage = page.getByText("2 / 3", { exact: true }).filter({ visible: true });
    await expect(reopenedPage.or(page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first()).first()).toBeVisible();
    if (!(await reopenedPage.isVisible())) {
      await page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first().click();
    }
    await renderedPdfPage(page, secondPage);
    await expect(reopenedPage).toBeVisible();
    expect(desktop.books()).toHaveLength(1);
    expect(desktop.unknownCommands).toEqual([]);
  } finally {
    desktop.dispose();
  }
});

test("reads extracted PDF text aloud and routes pause, resume, and stop to the selected engine", async ({ page }) => {
  const desktop = await installDesktopFixture(page);
  try {
    await uploadAndOpen(page);
    await title(page, "Text-to-Speech").click();

    await expect.poll(() => spoken(page)).toContain(firstPage);
    await page.getByRole("button", { name: "Pause reading", exact: true }).click();
    await expect.poll(() => speechControls(page)).toContain("pause");
    await page.getByRole("button", { name: "Start reading", exact: true }).click();
    await expect.poll(() => spoken(page)).toEqual([firstPage, firstPage]);
    const cancelsBeforeStop = (await speechControls(page)).filter((control) => control === "cancel").length;
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(async () => (await speechControls(page)).filter((control) => control === "cancel").length)
      .toBe(cancelsBeforeStop + 1);
    await expect(page.getByRole("button", { name: "Start reading", exact: true })).toBeVisible();
    expect(desktop.unknownCommands).toEqual([]);
  } finally {
    desktop.dispose();
  }
});

test("streams a story from current PDF text, plays it and reuses the saved narration", async ({ page }) => {
  const desktop = await installDesktopFixture(page, { storyteller: true });
  try {
    await uploadAndOpen(page);
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => spoken(page)).toContain(spokenStory);
    await expect(page.getByText(spokenStory, { exact: false }).filter({ visible: true }).first()).toBeVisible();
    expect(desktop.storyRequests).toHaveLength(1);
    expect(JSON.stringify(desktop.storyRequests[0])).toContain(firstPage);
    expect(desktop.storyRequests[0]).toMatchObject({ model: "fixture-model", stream: true });
    await title(page, "Cross-Page Memory").click();
    await expect(page.getByText(summary, { exact: true }).filter({ visible: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await title(page, "Storyteller Mode").click();
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => spoken(page)).toEqual([spokenStory, spokenStory]);
    expect(desktop.storyRequests).toHaveLength(1);
    expect(desktop.unknownCommands).toEqual([]);
  } finally {
    desktop.dispose();
  }
});