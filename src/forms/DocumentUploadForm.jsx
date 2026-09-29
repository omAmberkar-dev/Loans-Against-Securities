/*
 * Uploads one customer document (PDF or image, 2 MB at most) as base64.
 */
import React, { useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { Field } from "../components/Field.jsx";
export function DocumentUpload({ customerId, onSave }) {
  const [type, setType] = useState("PAN"),
    [file, setFile] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <form
      className="upload-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return;
        setBusy(true);
        try {
          if (file.size > 2 * 1024 * 1024)
            throw new Error("File must be below 2 MB.");
          const content = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(",")[1]);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          await onSave({
            id: customerId,
            name: file.name,
            mime: file.type,
            type,
            content,
          });
          setFile(null);
          e.target.reset();
          setError("");
        } catch (e) {
          setError(e.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>Upload a document</h3>
      <div className="form-grid">
        <Field label="Document type">
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {[
              "PAN",
              "Address proof",
              "COI",
              "MOA",
              "Agreement",
              "Collateral",
            ].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </Field>
        <Field label="PDF or image · maximum 2 MB">
          <input
            required
            type="file"
            accept="application/pdf,image/png,image/jpeg"
            onChange={(e) => setFile(e.target.files[0])}
          />
        </Field>
      </div>
      {error && <div className="error">{error}</div>}
      <Button disabled={busy || !file}>
        <Upload size={15} />
        {busy ? "Uploading…" : "Upload document"}
      </Button>
    </form>
  );
}
