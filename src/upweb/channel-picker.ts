import { STRINGS } from "../../copy/runtime.mjs";
import type { arena, ChannelSuggestion } from "./arena.mjs";

const DEBOUNCE_MS = 300;

export function setupChannelPicker(
  channel: HTMLInputElement,
  getAccount: () => Promise<ReturnType<typeof arena> | undefined>,
  owned: HTMLInputElement,
  list: HTMLElement,
  hint: HTMLElement,
  changed: () => void,
) {
  let timer: number | undefined;
  let request: AbortController | undefined;
  let items: ChannelSuggestion[] = [];
  let active = -1;

  function close() {
    window.clearTimeout(timer);
    request?.abort();
    items = [];
    active = -1;
    list.replaceChildren();
    list.hidden = true;
    channel.setAttribute("aria-expanded", "false");
    channel.removeAttribute("aria-activedescendant");
    hint.textContent = "";
  }

  function choose(item: ChannelSuggestion) {
    channel.value = item.slug;
    close();
    changed();
  }

  function render(suggestions: ChannelSuggestion[]) {
    items = suggestions;
    list.replaceChildren(
      ...items.map((item, index) => {
        const el = document.createElement("li");
        el.id = `${list.id}-${index}`;
        el.setAttribute("role", "option");
        el.setAttribute("aria-selected", "false");
        const name = document.createElement("strong");
        name.textContent = item.title;
        const detail = document.createElement("small");
        detail.textContent = [
          item.owned ? STRINGS.extension.capture.channelPicker.yours : item.owner,
          item.visibility,
          item.slug,
        ]
          .filter(Boolean)
          .join(STRINGS.extension.capture.channelPicker.detailSeparator);
        el.append(name, detail);
        el.onmousedown = (event) => event.preventDefault();
        el.onclick = () => choose(item);
        return el;
      }),
    );
    list.hidden = !items.length;
    channel.setAttribute("aria-expanded", String(items.length > 0));
  }

  function schedule() {
    close();
    if (channel.disabled) return;
    const query = channel.value.trim();
    const ownedOnly = owned.checked;
    timer = window.setTimeout(async () => {
      const pending = new AbortController();
      request = pending;
      try {
        const account = await getAccount();
        if (pending.signal.aborted || !account) return;
        hint.textContent = STRINGS.extension.capture.channelPicker.searchingAreNa;
        const { items, premiumSearchUnavailable } =
          await account.suggestChannels(query, {
            signal: pending.signal,
            ownedOnly,
          });
        if (pending.signal.aborted) return;
        render(items);
        hint.textContent = ownedOnly
          ? items.length
            ? ""
            : STRINGS.extension.capture.channelPicker.noOwnedChannelsMatchYouCanStill
          : premiumSearchUnavailable
            ? STRINGS.extension.capture.channelPicker.showingYourChannelsSiteWideSearchRequires
            : items.length
              ? ""
              : STRINGS.extension.capture.channelPicker.noMatchesYouCanStillEnterA;
      } catch {
        if (!pending.signal.aborted)
          hint.textContent =
            STRINGS.extension.capture.channelPicker.channelSearchFailedCheckYourAreNaSign;
      }
    }, DEBOUNCE_MS);
  }

  channel.addEventListener("focus", schedule);
  function closeOutsidePicker(event: FocusEvent) {
    if (event.relatedTarget !== owned && event.relatedTarget !== channel)
      close();
  }
  channel.addEventListener("blur", closeOutsidePicker);
  owned.addEventListener("blur", closeOutsidePicker);
  owned.addEventListener("change", schedule);
  channel.addEventListener("input", (event) => {
    changed();
    if (!(event as InputEvent).isComposing) schedule();
  });
  channel.addEventListener("compositionend", schedule);
  channel.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      close();
    } else if (event.key === "Enter" && active >= 0) {
      event.preventDefault();
      choose(items[active]);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!items.length) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      active =
        active < 0 && delta < 0
          ? items.length - 1
          : (active + delta + items.length) % items.length;
      for (let i = 0; i < list.children.length; i++) {
        list.children[i].setAttribute("aria-selected", String(i === active));
      }
      const selected = list.children[active];
      channel.setAttribute("aria-activedescendant", selected.id);
      selected.scrollIntoView({ block: "nearest" });
    }
  });
  return close;
}
