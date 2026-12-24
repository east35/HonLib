// Runs on the sign-in page, which is where every device ends up that is signed
// out, whether by its own button, by a new password or because time ran out.
// Removes what the app kept for opening without a server. Changes that were
// never sent stay: they are nowhere else.
try {
  localStorage.removeItem("ebook-library.lastProgress");
  localStorage.removeItem("ebook-library.replacedAnswered");
} catch {}
try {
  // Emptied rather than deleted, which another open tab could hold up. The
  // name and version are those of snapshotDb in journal-store.js.
  const open = indexedDB.open("honlib-journal", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("snapshot");
  open.onsuccess = () => {
    const tx = open.result.transaction("snapshot", "readwrite");
    tx.objectStore("snapshot").clear();
    tx.oncomplete = tx.onabort = () => open.result.close();
  };
} catch {}
