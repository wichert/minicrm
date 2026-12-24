/* Attachments of the reply form.

   Files that are picked or dropped are uploaded at once and become part of the
   shared draft: their card gets a checked draft_attachment field, which both the
   draft autosave (draft.js) and the form submit read. The file input holds
   exactly the files that are not uploaded: still busy, failed, or not allowed.
   The form submits those itself, so a reply never goes out without a file that
   is on the list. Without JavaScript the plain multi-file input still works. */

import { openReply } from "./reply.js";

const DROP_IDLE_MS = 500;
const THUMB_PX = 80; // Twice the displayed size, for high-density screens.

export function formatSize(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

function kindLabel(file) {
  if (file.type.startsWith("image/")) {
    return "Image";
  }
  if (file.type === "application/pdf") {
    return "PDF document";
  }
  if (file.type === "text/plain") {
    return "Text file";
  }
  const extension = /\.([a-z0-9]{1,5})$/i.exec(file.name);
  return extension ? `${extension[1].toUpperCase()} file` : "File";
}

// Drawn on a canvas because the page's CSP does not allow blob: image URLs.
// Images the browser cannot decode keep the document icon.
function showThumbnail(file, holder) {
  if (!file.type.startsWith("image/") || typeof createImageBitmap !== "function") {
    return;
  }
  createImageBitmap(file)
    .then((image) => {
      const canvas = document.createElement("canvas");
      canvas.width = THUMB_PX;
      canvas.height = THUMB_PX;
      const side = Math.min(image.width, image.height);
      canvas
        .getContext("2d")
        .drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, THUMB_PX, THUMB_PX);
      image.close();
      holder.classList.remove("attachment-thumb-doc");
      holder.replaceChildren(canvas);
    })
    .catch(() => {});
}

const hasFiles = (event) => Boolean(event.dataTransfer) && Array.from(event.dataTransfer.types).includes("Files");

export function setupReplyAttachments(root = document, fetchImpl = (...args) => window.fetch(...args), signal) {
  const field = root.querySelector("[data-attachment-field]");
  if (!field) {
    return;
  }
  const form = field.closest("form");
  const dropTarget = field.closest("[data-reply]") || form;
  const input = field.querySelector("input[type=file]");
  const list = field.querySelector("[data-attachment-list]");
  const status = field.querySelector("[data-attachment-status]");
  const template = field.querySelector("template");
  const maxBytes = Number(input.dataset.maxBytes);
  const uploadUrl = `${form.dataset.draftUrl}/attachments`;
  // Entries are {card, name, size, file, id, uploading, failed}. Files that are part of
  // the draft have an id; the others still need their file.
  let notice = ""; // Stays until the operator changes the list.
  let entries = Array.from(list.children, (card) => ({
    card,
    name: card.querySelector(".attachment-name").textContent,
    size: Number(card.dataset.size),
    id: card.querySelector("input").value,
  }));
  entries.forEach(bindRemove);

  // The server rejects empty files and oversized replies too, but only after the
  // upload. Native validation blocks the submit.
  function problem(total) {
    const empty = entries.find((entry) => entry.size === 0);
    if (empty) {
      return `“${empty.name}” is empty. Remove it to send your reply.`;
    }
    if (total > maxBytes) {
      return `These files are ${formatSize(total)} together, and the limit is ${formatSize(maxBytes)}. Remove some to send your reply.`;
    }
    return "";
  }

  function bindRemove(entry) {
    entry.card.querySelector("button").addEventListener("click", () => removeEntry(entry));
  }

  function createEntry(file) {
    const card = template.content.firstElementChild.cloneNode(true);
    const name = card.querySelector(".attachment-name");
    name.textContent = file.name;
    name.title = file.name;
    card.querySelector("button").setAttribute("aria-label", `Remove ${file.name}`);
    showThumbnail(file, card.querySelector(".attachment-thumb"));
    const entry = { card, name: file.name, size: file.size, file };
    bindRemove(entry);
    return entry;
  }

  function describe(entry) {
    if (!entry.file) {
      return; // Rendered by the server.
    }
    entry.card.toggleAttribute("data-uploading", Boolean(entry.uploading)); // draft.js waits for it.
    entry.card.toggleAttribute("data-upload-failed", Boolean(entry.failed));
    const state = entry.uploading ? "Uploading…" : entry.failed ? "Not saved in the draft" : formatSize(entry.size);
    entry.card.querySelector(".attachment-sub").textContent = `${kindLabel(entry.file)} · ${state}`;
  }

  function upload(entry) {
    entry.uploading = true;
    const data = new FormData();
    data.append("attachment", entry.file);
    Promise.resolve(fetchImpl(uploadUrl, { method: "POST", credentials: "same-origin", body: data }))
      .then((response) => {
        if (!response.ok) {
          throw new Error("upload failed");
        }
        return response.json();
      })
      .then(({ id }) => {
        entry.id = id;
        const field = document.createElement("input");
        field.type = "checkbox";
        field.name = "draft_attachment";
        field.value = id;
        field.checked = true;
        entry.card.prepend(field);
        entry.card.querySelector(".attachment-name").href = `${uploadUrl}/${id}`;
      })
      .catch(() => {
        entry.failed = true;
      })
      .finally(() => {
        entry.uploading = false;
        if (entries.includes(entry)) {
          refresh();
        }
      });
  }

  function update(next, newNotice = "") {
    notice = newNotice;
    entries = next;
    refresh();
  }

  function refresh() {
    const total = entries.reduce((sum, entry) => sum + entry.size, 0);
    const error = problem(total);
    if (!error) {
      entries.filter((entry) => !entry.id && !entry.uploading && !entry.failed).forEach(upload);
    }
    const transfer = new DataTransfer();
    entries.filter((entry) => !entry.id).forEach((entry) => transfer.items.add(entry.file));
    input.files = transfer.files;

    input.setCustomValidity(error);
    entries.forEach(describe);
    // Only touch the list when it changed: replacing it would drop keyboard focus.
    const cards = entries.map((entry) => entry.card);
    if (cards.length !== list.children.length || cards.some((card, index) => card !== list.children[index])) {
      list.replaceChildren(...cards);
    }
    list.hidden = entries.length === 0;
    const count = entries.length === 1 ? "1 file" : `${entries.length} files`;
    const failed = entries.some((entry) => entry.failed);
    const message =
      error ||
      notice ||
      (failed ? "Some files could not be saved in the draft. Save the draft to try again, or send them with your reply." : "") ||
      (entries.length ? `${count}, ${formatSize(total)} of ${formatSize(maxBytes)}` : `Up to ${formatSize(maxBytes)} in total`);
    if (status.textContent !== message) {
      status.textContent = message; // Announced by screen readers.
    }
    field.toggleAttribute("data-invalid", error !== "");
    form.dispatchEvent(new Event("attachmentschange"));
  }

  function removeEntry(entry) {
    const index = entries.indexOf(entry);
    update(entries.filter((other) => other !== entry));
    // The clicked button is gone; keep keyboard focus next to where it was.
    const buttons = list.querySelectorAll("button");
    (buttons[Math.min(index, buttons.length - 1)] || input).focus();
  }

  // A file edited on disk after it was picked can no longer be read. When a file
  // with that name is added again, it replaces the old version.
  function dropStale(added) {
    entries
      .filter((known) => known.file && !added.includes(known) && added.some((entry) => entry.name === known.name))
      .forEach((known) => {
        known.file
          .slice(0, 1)
          .arrayBuffer()
          .catch(() => update(entries.filter((entry) => entry !== known), notice));
      });
  }

  function add(files, notice) {
    const added = files.map(createEntry);
    update([...entries, ...added], notice);
    dropStale(added);
  }

  // Take over what the input holds when the browser changed it without a change event.
  function adopt() {
    const held = Array.from(input.files);
    if (held.length > 0) {
      const kept = entries.filter((entry) => entry.id || held.includes(entry.file));
      const added = held.filter((file) => !entries.some((entry) => entry.file === file));
      update([...kept, ...added.map(createEntry)]);
    }
  }

  function retry() {
    entries.forEach((entry) => {
      entry.failed = false;
    });
    update(entries);
  }

  input.addEventListener("change", () => add(Array.from(input.files)));
  // Fired instead of change when the same path is picked again; the input may
  // then hold a newer version of the file.
  input.addEventListener("cancel", adopt);
  // Browsers restore a selection on back navigation only just before pageshow.
  window.addEventListener("pageshow", adopt, { signal });
  // Otherwise the files of a discarded reply would be sent with the next one.
  form.addEventListener("draftdiscarded", () => update([]));
  form.querySelector("[data-save-draft]")?.addEventListener("click", retry);

  // Files can be dropped anywhere on the reply, also when it is closed. Elsewhere on the page a drop
  // is ignored, because the browser would leave the page to open the file.
  // Capturing on window comes before the rich-text editor's own drop handling.
  let idle;
  const endDrag = () => {
    clearTimeout(idle);
    dropTarget.removeAttribute("data-dropping");
  };
  window.addEventListener(
    "dragover",
    (event) => {
      if (!hasFiles(event)) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = dropTarget.contains(event.target) ? "copy" : "none";
      dropTarget.setAttribute("data-dropping", "");
      // dragover repeats while files hover the page. Its absence is a more reliable
      // sign that they left than dragleave, which also fires between elements.
      clearTimeout(idle);
      idle = setTimeout(endDrag, DROP_IDLE_MS);
    },
    { capture: true, signal }
  );
  window.addEventListener(
    "drop",
    (event) => {
      if (!hasFiles(event)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      endDrag();
      if (!dropTarget.contains(event.target)) {
        return;
      }
      // A dropped folder looks like a file, but cannot be read when sending.
      const items = Array.from(event.dataTransfer.items || []).filter((item) => item.kind === "file");
      const isFolder = (index) => Boolean(items[index]?.webkitGetAsEntry?.()?.isDirectory);
      const dropped = Array.from(event.dataTransfer.files);
      const added = dropped.filter((_, index) => !isFolder(index));
      openReply({ focus: false });
      add(added, added.length < dropped.length ? "Folders can’t be attached. Add the files inside them instead." : "");
    },
    { capture: true, signal }
  );

  update([...entries, ...Array.from(input.files, createEntry)]);
}
