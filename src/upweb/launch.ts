export {};
const status = document.querySelector<HTMLElement>("#state")!;

document.querySelector<HTMLButtonElement>("#open")!.onclick = async () => {
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!tab?.id || !/^https?:\/\//i.test(tab.url ?? ""))
      throw new Error("Open a regular website first.");
    await chrome.windows.create({
      url: chrome.runtime.getURL(`upweb-control.html?tab=${tab.id}`),
      type: "popup",
      width: 470,
      height: 730,
    });
    window.close();
  } catch (error) {
    status.textContent = String(error instanceof Error ? error.message : error);
  }
};
