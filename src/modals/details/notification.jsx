/* The notification record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { download } from "../../utils/export.js";
export function notificationDetail(workspace) {
  const { data, modal } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const n = data.notifications.find((n) => n.id === modal.id);
  title = n.subject;
  sub = n.recipient;
  body = (
    <>
      <Badge>{n.status}</Badge>
      <p className="notification-body">{n.body}</p>
    </>
  );
  actions = (
    <Button
      onClick={() =>
        download(
          n.id + ".txt",
          `To: ${n.recipient}\nSubject: ${n.subject}\n\n${n.body}`,
        )
      }
    >
      Download draft
    </Button>
  );
  return { title, sub, body, actions };
}
