/* Attachments of the reply form.

   A file input replaces its whole selection every time the picker is used. This
   module keeps the list itself: files that are picked or dropped are added to
   it, each file can be removed, and the result is written back to the input so
   the form submits it normally. Without JavaScript the plain multi-file input
   still works. */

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

export function setupReplyAttachments(root = document) {
  const field = root.querySelector("[data-attachment-field]");
  if (!field) {
    return;
  }
  const form = field.closest("form");
  const dropTarget = field.closest(".reply-card") || form;
  const input = field.querySelector("input[type=file]");
  const list = field.querySelector("[data-attachment-list]");
  const status = field.querySelector("[data-attachment-status]");
  const template = field.querySelector("template");
  const maxBytes = Number(input.dataset.maxBytes);
  const cards = new WeakMap(); // Reused, so thumbnails are not decoded again on every change.
  let files = [];

  // The server rejects empty files and oversized replies too, but only after the
  // upload, and the selection is then gone. Native validation blocks the submit.
  function problem(total) {
    const empty = files.find((file) => file.size === 0);
    if (empty) {
      return `“${empty.name}” is empty. Remove it to send your reply.`;
    }
    if (total > maxBytes) {
      return `These files are ${formatSize(total)} together, and the limit is ${formatSize(maxBytes)}. Remove some to send your reply.`;
    }
    return "";
  }

  function card(file) {
    if (!cards.has(file)) {
      const item = template.content.firstElementChild.cloneNode(true);
      const name = item.querySelector(".attachment-name");
      name.textContent = file.name;
      name.title = file.name;
      item.querySelector(".attachment-sub").textContent = `${kindLabel(file)} · ${formatSize(file.size)}`;
      const remove = item.querySelector("button");
      remove.setAttribute("aria-label", `Remove ${file.name}`);
      remove.addEventListener("click", () => removeFile(file));
      showThumbnail(file, item.querySelector(".attachment-thumb"));
      cards.set(file, item);
    }
    return cards.get(file);
  }

  function update(next, notice = "") {
    files = next;
    const transfer = new DataTransfer();
    files.forEach((file) => transfer.items.add(file));
    input.files = transfer.files;

    const total = files.reduce((sum, file) => sum + file.size, 0);
    const error = problem(total);
    input.setCustomValidity(error);
    list.replaceChildren(...files.map(card));
    list.hidden = files.length === 0;
    const count = files.length === 1 ? "1 file" : `${files.length} files`;
    status.textContent =
      error ||
      notice ||
      (files.length ? `${count}, ${formatSize(total)} of ${formatSize(maxBytes)}` : `Up to ${formatSize(maxBytes)} in total`);
    field.toggleAttribute("data-invalid", error !== "");
  }

  function removeFile(file) {
    const index = files.indexOf(file);
    update(files.filter((other) => other !== file));
    // The clicked button is gone; keep keyboard focus next to where it was.
    const buttons = list.querySelectorAll("button");
    (buttons[Math.min(index, buttons.length - 1)] || input).focus();
  }

  // A file edited on disk after it was picked can no longer be read, and would
  // make the whole submit fail. Drop it once a file with that name is added again.
  function dropStale(added) {
    files
      .filter((known) => !added.includes(known) && added.some((file) => file.name === known.name))
      .forEach((known) => {
        known
          .slice(0, 1)
          .arrayBuffer()
          .catch(() => update(files.filter((file) => file !== known)));
      });
  }

  function add(added, notice) {
    update([...files, ...added], notice);
    dropStale(added);
  }

  // Take over what the input holds when the browser changed it without a change event.
  function adopt() {
    if (input.files.length > 0) {
      update(Array.from(input.files));
    }
  }

  input.addEventListener("change", () => add(Array.from(input.files)));
  // Fired instead of change when the same path is picked again; the input may
  // then hold a newer version of the file.
  input.addEventListener("cancel", adopt);
  // Browsers restore a selection on back navigation only just before pageshow.
  window.addEventListener("pageshow", adopt);
  // Otherwise the files of a discarded reply would be sent with the next one.
  form.addEventListener("draftdiscarded", () => update([]));

  // Files can be dropped anywhere on the reply card. Elsewhere on the page a drop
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
    true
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
      add(added, added.length < dropped.length ? "Folders can’t be attached. Add the files inside them instead." : "");
    },
    true
  );

  update(Array.from(input.files));
}
