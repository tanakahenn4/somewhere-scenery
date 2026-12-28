const assert = require("node:assert/strict");
const test = require("node:test");
const {getApps, initializeApp} = require("firebase-admin/app");
const {getFirestore} = require("firebase-admin/firestore");

const projectId = process.env.GCLOUD_PROJECT || "nekocatsmap";
const functionBaseUrl =
  `http://127.0.0.1:5001/${projectId}/asia-northeast1`;

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error("FIRESTORE_EMULATOR_HOST is required.");
}

if (getApps().length === 0) {
  initializeApp({projectId});
}
const db = getFirestore();

async function callFunction(name, data) {
  const response = await fetch(`${functionBaseUrl}/${name}`, {
    method: "POST",
    headers: {"content-type": "application/json"},
    body: JSON.stringify({data}),
  });
  return {
    status: response.status,
    body: await response.json(),
  };
}

const markerInput = {
  category: "interesting_scenery",
  title: "エミュレータテスト",
  memo: "保存と編集と削除を確認",
  locationName: "東京都千代田区",
  lat: 35.681236,
  lng: 139.767125,
  pano: "emulator-pano-id",
  heading: 120.5,
  pitch: -3.25,
  zoom: 2,
  password: "local-test-password",
};

test("callable marker lifecycle uses private credentials", async () => {
  const invalidCreate = await callFunction("createMarker", {
    ...markerInput,
    category: "not-a-category",
  });
  assert.equal(invalidCreate.status, 400);
  assert.equal(invalidCreate.body.error.status, "INVALID_ARGUMENT");

  const created = await callFunction("createMarker", markerInput);
  assert.equal(created.status, 200);
  const markerId = created.body.result.markerId;
  assert.ok(markerId);

  const markerRef = db.collection("mapMarkers").doc(markerId);
  const credentialRef = db.collection("markerCredentials").doc(markerId);
  const [markerSnapshot, credentialSnapshot] = await Promise.all([
    markerRef.get(),
    credentialRef.get(),
  ]);
  assert.equal(markerSnapshot.exists, true);
  assert.equal(credentialSnapshot.exists, true);

  const marker = markerSnapshot.data();
  const credential = credentialSnapshot.data();
  assert.equal(marker.title, markerInput.title);
  assert.equal(marker.category, markerInput.category);
  assert.equal(marker.ownerUid, null);
  assert.equal(marker.migratedAt, null);
  assert.equal(marker.likeCount, 0);
  assert.ok(marker.createdAt);
  assert.equal("editPasswordHash" in marker, false);
  assert.match(
    credential.editPasswordHash,
    /^pbkdf2-sha256\$600000\$[^$]+\$[^$]+$/,
  );
  assert.notEqual(credential.editPasswordHash, markerInput.password);

  const firstLike = await callFunction("likeMarker", {
    markerId,
    action: "like",
  });
  assert.equal(firstLike.status, 200);
  assert.equal(firstLike.body.result.markerId, markerId);
  assert.equal(firstLike.body.result.likeCount, 1);
  assert.equal(firstLike.body.result.liked, true);
  assert.equal((await markerRef.get()).data().likeCount, 1);

  const unlike = await callFunction("likeMarker", {
    markerId,
    action: "unlike",
  });
  assert.equal(unlike.status, 200);
  assert.equal(unlike.body.result.likeCount, 0);
  assert.equal(unlike.body.result.liked, false);
  assert.equal((await markerRef.get()).data().likeCount, 0);

  const unlikeAtZero = await callFunction("likeMarker", {
    markerId,
    action: "unlike",
  });
  assert.equal(unlikeAtZero.status, 200);
  assert.equal(unlikeAtZero.body.result.likeCount, 0);
  assert.equal((await markerRef.get()).data().likeCount, 0);

  const relike = await callFunction("likeMarker", {
    markerId,
    action: "like",
  });
  assert.equal(relike.status, 200);
  assert.equal(relike.body.result.likeCount, 1);
  assert.equal(relike.body.result.liked, true);
  assert.equal((await markerRef.get()).data().likeCount, 1);

  await markerRef.update({likeCount: 7});
  const nextLike = await callFunction("likeMarker", {markerId});
  assert.equal(nextLike.status, 200);
  assert.equal(nextLike.body.result.likeCount, 8);
  assert.equal((await markerRef.get()).data().likeCount, 8);

  const missingLike = await callFunction("likeMarker", {
    markerId: "missing-marker",
  });
  assert.equal(missingLike.status, 404);
  assert.equal(missingLike.body.error.status, "NOT_FOUND");

  const invalidLike = await callFunction("likeMarker", {
    markerId: "invalid/marker-id",
  });
  assert.equal(invalidLike.status, 400);
  assert.equal(invalidLike.body.error.status, "INVALID_ARGUMENT");

  const invalidLikeAction = await callFunction("likeMarker", {
    markerId,
    action: "remove-all",
  });
  assert.equal(invalidLikeAction.status, 400);
  assert.equal(invalidLikeAction.body.error.status, "INVALID_ARGUMENT");

  const invalidUpdate = await callFunction("updateMarker", {
    markerId,
    password: markerInput.password,
    category: "not-a-category",
    title: "変更不可",
    memo: "変更不可",
  });
  assert.equal(invalidUpdate.status, 400);
  assert.equal(invalidUpdate.body.error.status, "INVALID_ARGUMENT");
  assert.equal((await markerRef.get()).data().category, markerInput.category);

  const view = {heading: 307.5, pitch: 24.125, zoom: 1.5};
  const wrongUpdate = await callFunction("updateMarker", {
    markerId,
    password: "wrong-password",
    category: "creepy",
    view,
    title: "変更不可",
    memo: "変更不可",
  });
  assert.equal(wrongUpdate.status, 403);
  assert.equal(wrongUpdate.body.error.status, "PERMISSION_DENIED");
  assert.equal((await markerRef.get()).data().heading, markerInput.heading);

  const updated = await callFunction("updateMarker", {
    markerId,
    password: markerInput.password,
    category: "creepy",
    title: "変更後の題名",
    memo: "変更後のメモ",
    lat: 0,
    lng: 0,
    pano: "変更不可",
    heading: 0,
    pitch: 0,
    zoom: 0,
    createdAt: null,
    locationName: "変更不可",
    likeCount: 999,
  });
  assert.equal(updated.status, 200);
  const markerAfterUpdate = (await markerRef.get()).data();
  assert.equal(markerAfterUpdate.category, "creepy");
  assert.equal(markerAfterUpdate.title, "変更後の題名");
  assert.equal(markerAfterUpdate.memo, "変更後のメモ");
  assert.equal(markerAfterUpdate.lat, markerInput.lat);
  assert.equal(markerAfterUpdate.lng, markerInput.lng);
  assert.equal(markerAfterUpdate.pano, markerInput.pano);
  assert.equal(markerAfterUpdate.heading, markerInput.heading);
  assert.equal(markerAfterUpdate.pitch, markerInput.pitch);
  assert.equal(markerAfterUpdate.zoom, markerInput.zoom);
  assert.equal(markerAfterUpdate.locationName, markerInput.locationName);
  assert.equal(markerAfterUpdate.createdAt.isEqual(marker.createdAt), true);
  assert.equal(markerAfterUpdate.likeCount, 8);

  const edit = {markerId, password: markerInput.password, title: "視点の変更"};
  for (const invalidView of [
    null, {heading: 0}, {...view, heading: 360},
    {...view, pitch: -91}, {...view, zoom: 6},
  ]) {
    const invalid = await callFunction("updateMarker", {...edit, view: invalidView});
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.status, "INVALID_ARGUMENT");
  }
  assert.deepEqual((await markerRef.get()).data(), markerAfterUpdate);

  const changed = await callFunction("updateMarker", {
    ...edit,
    view: {...view, lat: 0, lng: 0, pano: "変更不可", likeCount: 0},
  });
  assert.equal(changed.status, 200);
  const expected = {...markerAfterUpdate, title: edit.title, memo: "", ...view};
  assert.deepEqual((await markerRef.get()).data(), expected);

  const textOnly = await callFunction("updateMarker", {...edit, memo: "視点を維持"});
  assert.equal(textOnly.status, 200);
  assert.deepEqual((await markerRef.get()).data(), {...expected, memo: "視点を維持"});

  const legacyRef = db.collection("mapMarkers").doc("legacy-without-credential");
  await legacyRef.set({title: "旧データ"});
  const legacyLike = await callFunction("likeMarker", {markerId: legacyRef.id});
  assert.equal(legacyLike.status, 200);
  assert.equal(legacyLike.body.result.likeCount, 1);
  assert.equal((await legacyRef.get()).data().likeCount, 1);
  const legacyUpdate = await callFunction("updateMarker", {
    markerId: legacyRef.id,
    password: markerInput.password,
    title: "変更不可",
    memo: "",
  });
  assert.equal(legacyUpdate.status, 403);
  const legacyDelete = await callFunction("deleteMarker", {
    markerId: legacyRef.id,
    password: markerInput.password,
  });
  assert.equal(legacyDelete.status, 403);
  assert.equal((await legacyRef.get()).exists, true);
  await legacyRef.delete();

  const wrongDelete = await callFunction("deleteMarker", {
    markerId,
    password: "wrong-password",
  });
  assert.equal(wrongDelete.status, 403);
  assert.equal((await markerRef.get()).exists, true);

  const deleted = await callFunction("deleteMarker", {
    markerId,
    password: markerInput.password,
  });
  assert.equal(deleted.status, 200);
  const [markerAfterDelete, credentialAfterDelete] = await Promise.all([
    markerRef.get(),
    credentialRef.get(),
  ]);
  assert.equal(markerAfterDelete.exists, false);
  assert.equal(credentialAfterDelete.exists, false);
});
