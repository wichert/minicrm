/* Running attachment list for the reply form.

   A file input replaces its whole selection every time the picker is used. This
   module keeps the list itself: newly picked files are added to it, each file
   can be removed, and the result is written back to the input so the form
   submits it normally. Without JavaScript the plain multi-file input still works. */

function formatSize(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function setupReplyAttachments(root = document) {
  const input = root.querySelector(".reply-form input[type=file][data-max-bytes]");
  const list = root.querySelector("[data-attachment-list]");
  if (!input || !list) {
    return;
  }
  let files = [];

  // The server rejects empty files and oversized replies too, but only after the
  // upload, and the selection is then gone. Native validation blocks the submit.
  function problem() {
    const empty = files.find((file) => file.size === 0);
    if (empty) {
      return `The attachment "${empty.name}" is empty. Remove it before sending.`;
    }
    const total = files.reduce((sum, file) => sum + file.size, 0);
    if (total > Number(input.dataset.maxBytes)) {
      return `These attachments are too large. They can be at most ${input.dataset.maxLabel} in total.`;
    }
    return "";
  }

  function render() {
    list.replaceChildren(
      ...files.map((file, index) => {
        const name = document.createElement("span");
        name.className = "reply-attachment-name";
        name.textContent = file.name;
        name.title = file.name;
        const size = document.createElement("span");
        size.className = "muted";
        size.textContent = formatSize(file.size);
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "btn btn-secondary btn-small";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove ${file.name}`);
        remove.addEventListener("click", () => removeAt(index));
        const item = document.createElement("li");
        item.append(name, size, remove);
        return item;
      })
    );
    list.hidden = files.length === 0;
  }

  function update(next) {
    files = next;
    const transfer = new DataTransfer();
    files.forEach((file) => transfer.items.add(file));
    input.files = transfer.files;
    input.setCustomValidity(problem());
    render();
  }

  function removeAt(index) {
    update(files.filter((_, i) => i !== index));
    // The clicked button is gone; keep keyboard focus next to where it was.
    const buttons = list.querySelectorAll("button");
    (buttons[Math.min(index, buttons.length - 1)] || input).focus();
  }

  // A file edited on disk after it was picked can no longer be read, and would
  // make the whole submit fail. Drop it once a file with that name is picked again.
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

  function addSelected() {
    const added = Array.from(input.files);
    update([...files, ...added]);
    dropStale(added);
  }

  // Take over what the input holds when the browser changed it without a change event.
  function adopt() {
    if (input.files.length > 0) {
      update(Array.from(input.files));
    }
  }

  input.addEventListener("change", () => {
    addSelected();
    input.reportValidity();
  });
  // Fired instead of change when the same path is picked again; the input may
  // then hold a newer version of the file.
  input.addEventListener("cancel", adopt);
  // Browsers restore a selection on back navigation only just before pageshow.
  window.addEventListener("pageshow", adopt);
  adopt();
}
