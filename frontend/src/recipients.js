/* Recipient checkboxes on the reply form.

   HTML cannot express "check at least one of these". The server rejects a reply
   without recipients, but by then the selected attachments are gone, so native
   validation blocks the submit up front. */

export function setupReplyRecipients(root = document) {
  const boxes = Array.from(root.querySelectorAll(".reply-form input[type=checkbox][name=recipient]"));
  if (!boxes.length) {
    return;
  }
  const validate = () => {
    boxes[0].setCustomValidity(boxes.some((box) => box.checked) ? "" : "Select at least one recipient.");
  };
  boxes.forEach((box) => box.addEventListener("change", validate));
  validate();
}
