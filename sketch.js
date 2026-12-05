let video;
let faceMesh;
let faces = [];
let audioCtx;
let mouthMonitorWorker;
let alertOscillator = null;


// -------------------------
// DOCUMENT PICTURE-IN-PICTURE
// -------------------------
// Opens a small, floating Novi window so the monitor stays visible while
// you browse another tab (for example, YouTube). This uses the Document
// Picture-in-Picture API, supported in current Chromium-based browsers.

let pipWindow = null;
let pipStatusElement = null;
let pipGuessElement = null;
let pipTimerElement = null;
let pipEnabled = false;
let pipAutoAttempted = false;
let pipLastAttempt = 0;

// Firebase is configured in firebase-config.js. If it is not configured,
// Novi continues to work locally and the cloud model features stay disabled.
let firebaseReady = false;
let firebaseUser = null;
let cloudDb = null;
let cloudSyncInProgress = false;

const FIREBASE_CONFIG = window.NOVI_FIREBASE_CONFIG || null;

async function openNoviPiP() {

  if (!("documentPictureInPicture" in window)) {
    setStatus(
      "Floating Novi is not supported here. Use current Chrome or Edge."
    );
    return;
  }

  if (pipWindow && !pipWindow.closed) {
    pipWindow.focus();
    return;
  }

  try {
    pipWindow = await documentPictureInPicture.requestWindow({
      width: 300,
      height: 205
    });

    pipEnabled = true;

    const style = pipWindow.document.createElement("style");
    style.textContent = `
      * { box-sizing: border-box; }
      html, body { margin: 0; width: 100%; height: 100%; }
      body {
        padding: 14px;
        background: #0b0b10;
        color: white;
        font-family: Arial, sans-serif;
        overflow: hidden;
      }
      .novi-pip {
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .novi-title {
        font-size: 19px;
        font-weight: 800;
        letter-spacing: .4px;
      }
      .novi-status {
        background: #15151d;
        border: 1px solid #292934;
        border-radius: 10px;
        padding: 9px 11px;
      }
      .novi-label {
        color: #999;
        font-size: 10px;
        letter-spacing: .5px;
        margin-bottom: 3px;
      }
      .novi-value {
        font-size: 16px;
        font-weight: 700;
      }
      .novi-monitoring { color: #69ff91; }
      .novi-alert { color: #ff6666; }
    `;
    pipWindow.document.head.appendChild(style);

    const container = pipWindow.document.createElement("div");
    container.className = "novi-pip";
    container.innerHTML = `
      <div class="novi-title">Novi</div>
      <div class="novi-status">
        <div class="novi-label">STATUS</div>
        <div class="novi-value novi-monitoring" id="pipStatus">● MONITORING</div>
      </div>
      <div class="novi-status">
        <div class="novi-label">CURRENT BEHAVIOR</div>
        <div class="novi-value" id="pipGuess">WAITING</div>
      </div>
      <div class="novi-status">
        <div class="novi-label">MOUTH OPEN</div>
        <div class="novi-value" id="pipTimer">0.0s</div>
      </div>
    `;
    pipWindow.document.body.appendChild(container);

    pipStatusElement = pipWindow.document.getElementById("pipStatus");
    pipGuessElement = pipWindow.document.getElementById("pipGuess");
    pipTimerElement = pipWindow.document.getElementById("pipTimer");

    pipWindow.addEventListener("pagehide", function() {
      pipEnabled = false;
      pipWindow = null;
      pipStatusElement = null;
      pipGuessElement = null;
      pipTimerElement = null;

    });

    setStatus("Floating Novi is active. You can switch tabs.");
    updateNoviPiP();

  } catch (error) {
    console.error("Could not open Novi Picture-in-Picture:", error);
    pipEnabled = false;
    pipWindow = null;
    setStatus("Could not open Floating Novi.");
  }
}

function updateNoviPiP() {

  if (!pipEnabled || !pipWindow || pipWindow.closed) {
    return;
  }

  if (pipGuessElement) {
    pipGuessElement.textContent = prediction || "WAITING";
  }

  if (pipTimerElement) {
    let seconds = 0;

    if (
      mouthOpenTrackerTime !== null &&
      prediction === "MOUTH OPEN"
    ) {
      seconds = (Date.now() - mouthOpenTrackerTime) / 1000;
    }

    pipTimerElement.textContent = seconds.toFixed(1) + "s";
  }

  if (pipStatusElement) {
    if (prediction === "MOUTH OPEN") {
      pipStatusElement.textContent = "● MOUTH OPEN";
      pipStatusElement.classList.remove("novi-monitoring");
      pipStatusElement.classList.add("novi-alert");
    } else if (prediction === "NO FACE") {
      pipStatusElement.textContent = "● NO FACE";
      pipStatusElement.classList.remove("novi-alert");
      pipStatusElement.classList.add("novi-monitoring");
    } else {
      pipStatusElement.textContent = "● MONITORING";
      pipStatusElement.classList.remove("novi-alert");
      pipStatusElement.classList.add("novi-monitoring");
    }
  }
}



let modelReady = false;
let classifier = null;
let modelTrained = false;

const classes = [
  "CLOSED",
  "TALKING",
  "YAWNING",
  "MOUTH OPEN",
  "OTHER"
];

const sequenceLength = 24;
const featureCount = 10;
const recordInterval = 60;

let samples = [];
let featureHistory = [];

let prediction = "WAITING";
let predictionConfidence = 0;

let currentState = -1;
let stateStartTime = 0;

let stateCounts = [0, 0, 0, 0, 0];
let stateTimes = [0, 0, 0, 0, 0];

let sessionStartTime = 0;
let activePage = "camera";
let statusDiv;

// -------------------------
// NOTIFICATIONS
// -------------------------

let notificationServiceWorker = null;

const ALERT_TIMEOUT_DURATION = 1000;
let mouthOpenTrackerTime = null;
let notificationSent = false;

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js")
    .then(function(registration) {
      console.log("Service Worker registered.");
      notificationServiceWorker = registration;
    })
    .catch(function(error) {
      console.error(
        "Service Worker registration failed:",
        error
      );
    });
}


// -------------------------
// WEB WORKER - BACKGROUND MONITORING
// -------------------------

function initializeWorker() {
  if (typeof(Worker) !== "undefined") {
    mouthMonitorWorker = new Worker("mouth-monitor-worker.js");
    
    // Listen for notifications from worker
    mouthMonitorWorker.onmessage = function(event) {
      if (event.data.type === 'SEND_NOTIFICATION') {
        console.log("🚨 Worker triggered alert!");
        if (!notificationSent) {
          triggerMouthOpenAlert();
          notificationSent = true;
        }
      }
    };
    
    console.log("Mouth monitor worker initialized");
  } else {
    console.log("Web Workers not supported - using main thread monitoring");
  }
}


// -------------------------
// CLOUD PERSONALIZED MODEL
// -------------------------
// Training examples are stored per Firebase user. The personalized model is
// rebuilt locally from those examples, so camera/video is never uploaded.

function setCloudStatus(message) {
  const el = document.getElementById("cloudStatus");
  if (el) el.textContent = message;
}

function isCloudConfigured() {
  return !!(
    FIREBASE_CONFIG &&
    FIREBASE_CONFIG.apiKey &&
    FIREBASE_CONFIG.authDomain &&
    FIREBASE_CONFIG.projectId
  );
}

async function initializeCloudModel() {
  if (!isCloudConfigured()) {
    setCloudStatus("Cloud model: not configured yet. Novi is using local training.");
    return;
  }

  try {
    if (!firebase.apps.length) {
      firebase.initializeApp(FIREBASE_CONFIG);
    }

    cloudDb = firebase.firestore();
    const authResult = await firebase.auth().signInAnonymously();
    firebaseUser = authResult.user;
    firebaseReady = true;

    setCloudStatus("Cloud model: signed in. Loading your training...");
    await loadCloudSamples();
  } catch (error) {
    console.error("Cloud model initialization failed:", error);
    setCloudStatus("Cloud model: unavailable. Novi is using local training.");
  }
}

function validateSample(sample) {
  if (!sample || !Array.isArray(sample.x)) return false;
  if (sample.x.length !== sequenceLength) return false;
  if (sample.y < 0 || sample.y >= classes.length) return false;

  return sample.x.every(frame =>
    Array.isArray(frame) &&
    frame.length === featureCount &&
    frame.every(value => Number.isFinite(Number(value)))
  );
}

async function saveSampleToCloud(sample) {
  if (!firebaseReady || !firebaseUser || !cloudDb || !validateSample(sample)) {
    return;
  }

  try {
    await cloudDb
      .collection("users")
      .doc(firebaseUser.uid)
      .collection("trainingSamples")
      .add({
        x: sample.x,
        y: sample.y,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
  } catch (error) {
    console.error("Could not save training example:", error);
    setCloudStatus("Cloud model: save failed; your local sample is still available.");
  }
}

async function loadCloudSamples() {
  if (!firebaseReady || !firebaseUser || !cloudDb) return;

  try {
    const snapshot = await cloudDb
      .collection("users")
      .doc(firebaseUser.uid)
      .collection("trainingSamples")
      .get();

    const loaded = [];
    snapshot.forEach(doc => {
      const data = doc.data();
      const sample = { x: data.x, y: Number(data.y) };
      if (validateSample(sample)) loaded.push(sample);
    });

    samples = loaded;
    updateTrainingCounts();
    updateTrainingButtonsState();

    setCloudStatus(
      "Cloud model: " + samples.length + " personalized training examples loaded."
    );
  } catch (error) {
    console.error("Could not load cloud training:", error);
    setCloudStatus("Cloud model: load failed; using local training.");
  }
}

async function resetPersonalizedModel() {
  const confirmed = confirm(
    "Reset your personalized model? This deletes your cloud training examples and restores Novi's default behavior model."
  );

  if (!confirmed) return;

  try {
    if (firebaseReady && firebaseUser && cloudDb) {
      const ref = cloudDb
        .collection("users")
        .doc(firebaseUser.uid)
        .collection("trainingSamples");

      const snapshot = await ref.get();
      const batch = cloudDb.batch();
      snapshot.forEach(doc => batch.delete(doc.ref));
      await batch.commit();
    }

    samples = [];
    featureHistory = [];

    if (classifier) {
      classifier.dispose();
      classifier = null;
    }

    modelTrained = false;
    updateTrainingCounts();
    updateTrainingButtonsState();

    const modelStatus = document.getElementById("modelStatus");
    if (modelStatus) modelStatus.innerText = "Default";

    setCloudStatus(
      firebaseReady
        ? "Cloud model: reset complete. Your personalized training was deleted."
        : "Cloud model: reset locally. Cloud storage is not configured."
    );
    setStatus("Personalized model reset. Novi is back to the default model.");
  } catch (error) {
    console.error("Could not reset personalized model:", error);
    setStatus("Could not reset the cloud model.");
  }
}

function updateTrainingButtonsState() {
  const trainButton = document.getElementById("trainBtn");
  if (trainButton) trainButton.disabled = samples.length < 10;
}

// -------------------------
// AUTOMATIC FLOATING NOVI
// -------------------------
// Browsers require a user activation to create a Document PiP window. Novi
// therefore makes a best-effort attempt when the tab is hidden. If the browser
// rejects the request, the page remains functional and the user can use a
// supported browser's own PiP controls. We do not fake a permission prompt.

async function attemptAutomaticPiP() {
  if (!document.hidden) return;
  if (!("documentPictureInPicture" in window)) return;
  if (pipWindow && !pipWindow.closed) return;

  const now = Date.now();
  if (now - pipLastAttempt < 5000) return;
  pipLastAttempt = now;
  pipAutoAttempted = true;

  try {
    await openNoviPiP();
  } catch (error) {
    console.info("Automatic PiP was blocked by the browser:", error);
    setStatus("Floating Novi needs a browser-approved user action to open.");
  }
}

// -------------------------
// PAGE VISIBILITY API - Keep running in background
// -------------------------

document.addEventListener("visibilitychange", function() {
  if (document.hidden) {
    console.log("Tab hidden - attempting Floating Novi.");
    attemptAutomaticPiP();
  } else {
    console.log("Tab visible again");
  }
});


// -------------------------
// SETUP
// -------------------------

function setup() {

  let canvas = createCanvas(640, 480);
  canvas.parent("canvasContainer");

  video = createCapture(VIDEO);
  video.size(640, 480);
  video.hide();

  statusDiv = document.getElementById("status");

  setupTabs();
  setupCorrectionButtons();
  setupTrainingButtons();
  setupStats();

  sessionStartTime = millis();

  // Initialize the background worker
  initializeWorker();

  initializeCloudModel();

  setStatus("Loading FaceMesh...");

  faceMesh = ml5.faceMesh(
    {
      maxFaces: 1,
      refineLandmarks: true,
      flipped: true
    },
    function() {

      modelReady = true;

      faceMesh.detectStart(
        video,
        function(results) {
          faces = results;
        }
      );

      setStatus("FaceMesh ready.");
    }
  );
}


// -------------------------
// DRAW
// -------------------------

function draw() {

  background(10);

  if (activePage === "camera") {
    drawCamera();
  }

  if (!modelReady) {

    if (activePage === "camera") {
      drawOverlay(
        "LOADING FACEMESH",
        color(255, 190, 50)
      );
    }

    updateStatsDisplay();
    updateNoviPiP();
    return;
  }


  if (faces.length === 0) {

    prediction = "NO FACE";
    predictionConfidence = 0;

    setCurrentState(-1);

    // Reset mouth timer if face disappears
    mouthOpenTrackerTime = null;
    notificationSent = false;

    if (activePage === "camera") {
      drawOverlay(
        "NO FACE DETECTED",
        color(255, 170, 0)
      );
    }

    updateCameraGuess();
    updateStatsDisplay();
    updateNoviPiP();

    return;
  }


  let frame = getFeatureFrame(faces[0]);

  if (!frame) {
    return;
  }


  featureHistory.push(frame);

  if (
    featureHistory.length >
    sequenceLength
  ) {
    featureHistory.shift();
  }


  if (
    modelTrained &&
    featureHistory.length >= sequenceLength
  ) {

    predictModel();

  } else {

    ruleBasedGuess(frame);

  }


  // -------------------------
  // SEND PREDICTION TO WORKER
  // -------------------------

  if (mouthMonitorWorker) {
    mouthMonitorWorker.postMessage({
      prediction: prediction,
      confidence: predictionConfidence
    });
  }


  // -------------------------
  // MOUTH OPEN TIMER
  // -------------------------
  // Keep the timer in the page for the PiP display. The Web Worker is the
  // single source of alert events when available, preventing duplicate alerts.

  if (prediction === "MOUTH OPEN") {
    if (mouthOpenTrackerTime === null) {
      mouthOpenTrackerTime = Date.now();
    }
  } else {
    mouthOpenTrackerTime = null;
    notificationSent = false;
  }


  if (activePage === "camera") {

    drawFacePoints(faces[0]);
    drawCameraInfo();

  }

  updateCameraGuess();
  updateStatsDisplay();
  updateNoviPiP();
}


// -------------------------
// ALERT TRIGGER - NOTIFICATIONS + AUDIO
// -------------------------

function triggerMouthOpenAlert() {

  console.log("🚨 MOUTH OPEN ALERT TRIGGERED!");

  // Try browser notification first
  sendMouthOpenNotification();

  // Also play audio alert (works everywhere!)
  playAudioAlert();
}


async function sendMouthOpenNotification() {

  if (!("Notification" in window)) {
    return;
  }

  if (Notification.permission !== "granted") {
    return;
  }

  try {
    const registration = await navigator.serviceWorker.ready;

    await registration.showNotification(
      "⚠️ MOUTH OPEN ALERT!",
      {
        body: "Your mouth has been open for too long. Close it!",
        tag: "mouth-open-alert",
        requireInteraction: true,
        badge: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='45' fill='%23FF0000'/></svg>"
      }
    );

    console.log("✅ Browser notification sent");

  } catch (error) {
    console.error("Notification failed:", error);
  }
}


function playAudioAlert() {

  if (!audioCtx) {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    } catch (e) {
      console.log("Audio context not available");
      return;
    }
  }

  // Resume audio context if suspended (common in browsers)
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }

  try {
    // Stop any existing alert
    if (alertOscillator) {
      alertOscillator.stop();
    }

    // Create new oscillator for beeping sound
    alertOscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();

    alertOscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);

    // High-pitched beep
    alertOscillator.type = 'sine';
    alertOscillator.frequency.value = 800;

    gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime);

    alertOscillator.start(audioCtx.currentTime);

    // Beep pattern: 200ms on, 100ms off, repeat 3 times
    const beepDuration = 0.2;
    const silenceDuration = 0.1;

    gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime);
    gainNode.gain.setValueAtTime(0, audioCtx.currentTime + beepDuration);
    gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime + beepDuration + silenceDuration);
    gainNode.gain.setValueAtTime(0, audioCtx.currentTime + beepDuration * 2 + silenceDuration);
    gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime + beepDuration * 2 + silenceDuration * 2);
    gainNode.gain.setValueAtTime(0, audioCtx.currentTime + beepDuration * 3 + silenceDuration * 2);

    alertOscillator.stop(audioCtx.currentTime + beepDuration * 3 + silenceDuration * 2);

    console.log("🔊 Audio alert playing");

  } catch (error) {
    console.error("Audio alert failed:", error);
  }
}


// -------------------------
// CAMERA
// -------------------------

function drawCamera() {

  if (
    !video ||
    video.elt.readyState < 2
  ) {
    return;
  }

  push();

  translate(width, 0);
  scale(-1, 1);

  image(
    video,
    0,
    0,
    width,
    height
  );

  pop();
}


// -------------------------
// FEATURES
// -------------------------

function getFeatureFrame(face) {

  if (
    !face.keypoints ||
    face.keypoints.length < 375
  ) {
    return null;
  }

  let p = face.keypoints;

  let nose = p[1];

  let topLip = p[13];
  let bottomLip = p[14];

  let leftMouth = p[61];
  let rightMouth = p[291];

  let leftEyeTop = p[159];
  let leftEyeBottom = p[145];

  let rightEyeTop = p[386];
  let rightEyeBottom = p[374];

  let leftBrow = p[70];
  let rightBrow = p[300];

  let faceLeft = p[234];
  let faceRight = p[454];

  let faceTop = p[10];
  let faceBottom = p[152];


  let faceWidth = dist(
    faceLeft.x,
    faceLeft.y,
    faceRight.x,
    faceRight.y
  );


  let faceHeight = dist(
    faceTop.x,
    faceTop.y,
    faceBottom.x,
    faceBottom.y
  );


  let mouthWidth = dist(
    leftMouth.x,
    leftMouth.y,
    rightMouth.x,
    rightMouth.y
  );


  if (
    faceWidth <= 1 ||
    faceHeight <= 1 ||
    mouthWidth <= 1
  ) {
    return null;
  }


  let lipDistance = dist(
    topLip.x,
    topLip.y,
    bottomLip.x,
    bottomLip.y
  );


  let mouthGap =
    lipDistance / faceHeight;


  let normalizedWidth =
    mouthWidth / faceWidth;


  let mouthRatio =
    lipDistance / mouthWidth;


  let leftEye =
    dist(
      leftEyeTop.x,
      leftEyeTop.y,
      leftEyeBottom.x,
      leftEyeBottom.y
    ) / faceHeight;


  let rightEye =
    dist(
      rightEyeTop.x,
      rightEyeTop.y,
      rightEyeBottom.x,
      rightEyeBottom.y
    ) / faceHeight;


  let mouthX =
    (
      (
        leftMouth.x +
        rightMouth.x
      ) / 2 -
      nose.x
    ) / faceWidth;


  let mouthY =
    (
      (
        leftMouth.y +
        rightMouth.y
      ) / 2 -
      nose.y
    ) / faceHeight;


  let browWidth =
    dist(
      leftBrow.x,
      leftBrow.y,
      rightBrow.x,
      rightBrow.y
    ) / faceWidth;


  let noseX =
    (
      nose.x -
      faceLeft.x
    ) / faceWidth;


  let noseY =
    (
      nose.y -
      faceTop.y
    ) / faceHeight;


  return [
    mouthGap,
    normalizedWidth,
    mouthRatio,
    leftEye,
    rightEye,
    mouthX,
    mouthY,
    browWidth,
    noseX,
    noseY
  ];
}


// -------------------------
// RULE BASED PREDICTION
// -------------------------

function ruleBasedGuess(frame) {

  let mouthRatio = frame[2];

  let eyeLeft = frame[3];
  let eyeRight = frame[4];

  let averageEye =
    (
      eyeLeft +
      eyeRight
    ) / 2;


  if (mouthRatio > 0.45) {

    prediction = "MOUTH OPEN";
    predictionConfidence = 0.8;

    setCurrentState(3);

    return;
  }


  if (
    mouthRatio > 0.25 &&
    averageEye < 0.045
  ) {

    prediction = "YAWNING";
    predictionConfidence = 0.65;

    setCurrentState(2);

    return;
  }


  prediction = "CLOSED";
  predictionConfidence = 0.7;

  setCurrentState(0);
}


// -------------------------
// ML MODEL
// -------------------------

function predictModel() {

  if (
    !classifier ||
    featureHistory.length <
    sequenceLength
  ) {
    return;
  }


  let flattened = [];


  for (
    let frame of featureHistory
  ) {

    for (
      let value of frame
    ) {

      flattened.push(value);

    }
  }


  tf.tidy(function() {

    let input =
      tf.tensor2d(
        [flattened],
        [
          1,
          sequenceLength *
          featureCount
        ]
      );


    let output =
      classifier.predict(input);


    let values =
      output.dataSync();


    let best = 0;


    for (
      let i = 1;
      i < values.length;
      i++
    ) {

      if (
        values[i] >
        values[best]
      ) {

        best = i;

      }

    }


    prediction =
      classes[best];


    predictionConfidence =
      values[best];


    if (
      predictionConfidence < 0.55
    ) {

      setCurrentState(4);

    } else {

      setCurrentState(best);

    }

  });
}


// -------------------------
// TRAINING
// -------------------------

function correctCurrentBehavior(index) {

  if (
    featureHistory.length <
    sequenceLength
  ) {

    setStatus(
      "Wait until the face sequence fills."
    );

    return;
  }


  let sequence = [];


  for (
    let i = 0;
    i < featureHistory.length;
    i++
  ) {

    let frame =
      featureHistory[i];

    sequence.push(
      Array.from(frame)
    );

  }


  const newSample = {
    x: sequence,
    y: index
  };

  samples.push(newSample);
  saveSampleToCloud(newSample);

  updateTrainingCounts();
  updateTrainingButtonsState();


  setStatus(
    "Added example: " +
    classes[index]
  );
}


function setupCorrectionButtons() {

  document.getElementById(
    "correctClosed"
  ).onclick =
    function() {
      correctCurrentBehavior(0);
    };


  document.getElementById(
    "correctTalking"
  ).onclick =
    function() {
      correctCurrentBehavior(1);
    };


  document.getElementById(
    "correctYawning"
  ).onclick =
    function() {
      correctCurrentBehavior(2);
    };


  document.getElementById(
    "correctOpen"
  ).onclick =
    function() {
      correctCurrentBehavior(3);
    };


  document.getElementById(
    "correctOther"
  ).onclick =
    function() {
      correctCurrentBehavior(4);
    };
}


function trainModel() {

  if (
    samples.length < 10
  ) {

    setStatus(
      "Collect at least 10 examples first."
    );

    return;
  }


  let xData = [];
  let yData = [];


  for (
    let sample of samples
  ) {

    let row = [];


    for (
      let frame of sample.x
    ) {

      for (
        let value of frame
      ) {

        row.push(
          Number(value)
        );

      }

    }


    if (
      row.length !==
      sequenceLength *
      featureCount
    ) {
      continue;
    }


    xData.push(row);


    let label =
      new Array(5).fill(0);


    label[sample.y] = 1;


    yData.push(label);

  }


  if (
    xData.length < 10
  ) {

    setStatus(
      "Not enough valid samples."
    );

    return;
  }


  setStatus("Training...");


  let xs =
    tf.tensor2d(xData);


  let ys =
    tf.tensor2d(yData);


  if (classifier) {
    classifier.dispose();
  }


  classifier =
    tf.sequential();


  classifier.add(
    tf.layers.dense({
      inputShape: [
        sequenceLength *
        featureCount
      ],
      units: 128,
      activation: "relu"
    })
  );


  classifier.add(
    tf.layers.dropout({
      rate: 0.25
    })
  );


  classifier.add(
    tf.layers.dense({
      units: 64,
      activation: "relu"
    })
  );


  classifier.add(
    tf.layers.dense({
      units: 5,
      activation: "softmax"
    })
  );


  classifier.compile({

    optimizer:
      tf.train.adam(0.001),

    loss:
      "categoricalCrossentropy",

    metrics:
      ["accuracy"]

  });


  classifier.fit(
    xs,
    ys,
    {

      epochs: 40,

      batchSize:
        Math.min(
          16,
          xData.length
        ),

      shuffle: true,


      callbacks: {

        onEpochEnd:
          async function(
            epoch,
            logs
          ) {

            let accuracy =
              logs.accuracy ??
              logs.acc ??
              0;


            setStatus(
              "Training " +
              (epoch + 1) +
              "/40  " +
              (
                accuracy * 100
              ).toFixed(1) +
              "%"
            );


            await tf.nextFrame();

          },


        onTrainEnd:
          function() {

            xs.dispose();
            ys.dispose();

            modelTrained = true;


            document.getElementById(
              "saveModelBtn"
            ).disabled = false;


            document.getElementById(
              "modelStatus"
            ).innerText =
              "Trained";


            setStatus(
              "Model trained."
            );

          }

      }

    }
  );
}


// -------------------------
// SAVE / LOAD MODEL
// -------------------------

function saveModel() {

  if (
    !classifier ||
    !modelTrained
  ) {
    return;
  }


  classifier.save(
    "downloads://face-behavior-model"
  );


  setStatus(
    "Model downloaded."
  );
}


function loadModel() {

  let input =
    document.createElement(
      "input"
    );


  input.type = "file";

  input.accept = ".json";


  input.onchange =
    async function(event) {

      let file =
        event.target.files[0];


      if (!file) {
        return;
      }


      try {

        classifier =
          await tf.loadLayersModel(
            tf.io.browserFiles(
              [file]
            )
          );


        modelTrained = true;


        document.getElementById(
          "saveModelBtn"
        ).disabled = false;


        document.getElementById(
          "modelStatus"
        ).innerText =
          "Loaded";


        setStatus(
          "Model loaded."
        );


      } catch (error) {

        console.error(error);


        setStatus(
          "Model load failed."
        );

      }

    };


  input.click();
}


// -------------------------
// SAMPLES
// -------------------------

function saveSamples() {

  let data =
    JSON.stringify(samples);


  let blob =
    new Blob(
      [data],
      {
        type:
          "application/json"
      }
    );


  let url =
    URL.createObjectURL(blob);


  let link =
    document.createElement("a");


  link.href = url;


  link.download =
    "face-behavior-samples.json";


  document.body.appendChild(link);


  link.click();


  document.body.removeChild(link);


  URL.revokeObjectURL(url);


  setStatus(
    "Samples downloaded."
  );
}


function loadSamples() {

  let input =
    document.createElement("input");


  input.type = "file";

  input.accept = ".json";


  input.onchange =
    function(event) {

      let file =
        event.target.files[0];


      if (!file) {
        return;
      }


      let reader =
        new FileReader();


      reader.onload =
        function() {

          try {

            let loaded =
              JSON.parse(
                reader.result
              );


            if (
              !Array.isArray(loaded)
            ) {

              throw new Error(
                "Invalid sample file"
              );

            }


            let valid = [];


            for (
              let sample of loaded
            ) {

              if (
                !sample ||
                !Array.isArray(sample.x)
              ) {
                continue;
              }


              if (
                sample.x.length !==
                sequenceLength
              ) {
                continue;
              }


              if (
                sample.y < 0 ||
                sample.y >= 5
              ) {
                continue;
              }


              let good = true;


              for (
                let frame of sample.x
              ) {

                if (
                  !Array.isArray(frame) ||
                  frame.length !==
                  featureCount
                ) {

                  good = false;
                  break;

                }

              }


              if (good) {
                valid.push(sample);
              }

            }


            samples = valid;


            updateTrainingCounts();
            updateTrainingButtonsState();


            setStatus(
              "Loaded " +
              samples.length +
              " samples."
            );


          } catch (error) {

            console.error(error);


            setStatus(
              "Invalid sample file."
            );

          }

        };


      reader.readAsText(file);

    };


  input.click();
}


function clearSamples() {

  if (confirm("Clear all training samples? This also removes your cloud training examples when cloud storage is enabled.")) {
    resetCloudSamplesOnly();
  }
}

async function resetCloudSamplesOnly() {
  try {
    if (firebaseReady && firebaseUser && cloudDb) {
      const ref = cloudDb
        .collection("users")
        .doc(firebaseUser.uid)
        .collection("trainingSamples");
      const snapshot = await ref.get();
      const batch = cloudDb.batch();
      snapshot.forEach(doc => batch.delete(doc.ref));
      await batch.commit();
    }

    samples = [];
    featureHistory = [];
    updateTrainingCounts();
    updateTrainingButtonsState();
    setCloudStatus(firebaseReady ? "Cloud model: training examples cleared." : "Cloud model: not configured.");
    setStatus("Training samples cleared.");
  } catch (error) {
    console.error("Could not clear cloud samples:", error);
    setStatus("Could not clear cloud training samples.");
  }
}


function updateTrainingCounts() {

  let counts = [
    0,
    0,
    0,
    0,
    0
  ];


  for (
    let sample of samples
  ) {

    if (
      sample.y >= 0 &&
      sample.y < 5
    ) {

      counts[
        sample.y
      ]++;

    }

  }


  document.getElementById(
    "closedCount"
  ).innerText =
    counts[0];


  document.getElementById(
    "talkingCount"
  ).innerText =
    counts[1];


  document.getElementById(
    "yawnCount"
  ).innerText =
    counts[2];


  document.getElementById(
    "openCount"
  ).innerText =
    counts[3];


  document.getElementById(
    "otherCount"
  ).innerText =
    counts[4];


  document.getElementById(
    "trainBtn"
  ).disabled =
    samples.length < 10;
}


// -------------------------
// STATS
// -------------------------

function setCurrentState(state) {

  let now = millis();


  if (
    state === currentState
  ) {
    return;
  }


  if (
    currentState >= 0
  ) {

    stateTimes[
      currentState
    ] +=
      now -
      stateStartTime;

  }


  currentState = state;

  stateStartTime = now;


  if (
    state >= 0
  ) {

    stateCounts[state]++;

  }
}


function updateCameraGuess() {

  let element =
    document.getElementById(
      "cameraGuess"
    );


  if (!element) {
    return;
  }


  element.innerText =
    "Current guess: " +
    prediction +
    " (" +
    (
      predictionConfidence * 100
    ).toFixed(0) +
    "%)";
}


function updateStatsDisplay() {

  let now = millis();


  let times =
    stateTimes.slice();


  if (
    currentState >= 0
  ) {

    times[
      currentState
    ] +=
      now -
      stateStartTime;

  }


  document.getElementById(
    "currentState"
  ).innerText =
    currentState >= 0
      ? classes[currentState]
      : "Waiting";


  document.getElementById(
    "confidence"
  ).innerText =
    (
      predictionConfidence * 100
    ).toFixed(0) + "%";


  document.getElementById(
    "closedStats"
  ).innerText =
    stateCounts[0];


  document.getElementById(
    "talkingStats"
  ).innerText =
    stateCounts[1];


  document.getElementById(
    "yawnStats"
  ).innerText =
    stateCounts[2];


  document.getElementById(
    "openStats"
  ).innerText =
    stateCounts[3];


  document.getElementById(
    "otherStats"
  ).innerText =
    stateCounts[4];


  document.getElementById(
    "closedTime"
  ).innerText =
    formatSeconds(times[0]);


  document.getElementById(
    "talkingTime"
  ).innerText =
    formatSeconds(times[1]);


  document.getElementById(
    "yawnTime"
  ).innerText =
    formatSeconds(times[2]);


  document.getElementById(
    "openTime"
  ).innerText =
    formatSeconds(times[3]);


  document.getElementById(
    "otherTime"
  ).innerText =
    formatSeconds(times[4]);


  document.getElementById(
    "sessionTime"
  ).innerText =
    formatClock(
      (
        now -
        sessionStartTime
      ) / 1000
    );
}


function resetStats() {

  stateCounts = [
    0,
    0,
    0,
    0,
    0
  ];


  stateTimes = [
    0,
    0,
    0,
    0,
    0
  ];


  currentState = -1;


  stateStartTime =
    millis();


  setStatus(
    "Stats reset."
  );
}


// -------------------------
// DRAWING
// -------------------------

function drawFacePoints(face) {

  let indices = [
    13,
    14,
    61,
    291,
    159,
    145,
    386,
    374
  ];


  fill(
    0,
    200,
    255
  );


  noStroke();


  for (
    let index of indices
  ) {

    let p =
      face.keypoints[index];


    ellipse(
      width - p.x,
      p.y,
      7,
      7
    );

  }
}


function drawCameraInfo() {

  fill(
    0,
    0,
    0,
    190
  );


  noStroke();


  rect(
    10,
    10,
    440,
    95,
    8
  );


  fill(255);


  textAlign(
    LEFT,
    CENTER
  );


  textSize(20);


  text(
    prediction,
    25,
    35
  );


  fill(
    predictionConfidence > 0.7
      ? color(70, 255, 120)
      : color(255, 190, 60)
  );


  textSize(15);


  text(
    "Confidence: " +
    (
      predictionConfidence * 100
    ).toFixed(0) +
    "%",
    25,
    61
  );


  if (!modelTrained) {

    fill(
      255,
      190,
      60
    );


    textSize(12);


    text(
      "EXPERIMENTAL RULE-BASED GUESS",
      250,
      61
    );

  }
}


function drawOverlay(
  textValue,
  col
) {

  fill(
    0,
    0,
    0,
    190
  );


  noStroke();


  rect(
    10,
    10,
    440,
    55,
    8
  );


  fill(col);


  textAlign(
    LEFT,
    CENTER
  );


  textSize(18);


  text(
    textValue,
    25,
    38
  );
}


// -------------------------
// TABS
// -------------------------

function setupTabs() {

  document.getElementById(
    "cameraTab"
  ).onclick =
    function() {
      showPage("camera");
    };


  document.getElementById(
    "trainingTab"
  ).onclick =
    function() {
      showPage("training");
    };


  document.getElementById(
    "statsTab"
  ).onclick =
    function() {
      showPage("stats");
    };
}


function showPage(page) {

  activePage = page;


  document.getElementById(
    "cameraPage"
  ).style.display =
    page === "camera"
      ? "block"
      : "none";


  document.getElementById(
    "trainingPage"
  ).style.display =
    page === "training"
      ? "block"
      : "none";


  document.getElementById(
    "statsPage"
  ).style.display =
    page === "stats"
      ? "block"
      : "none";


  document.getElementById(
    "cameraTab"
  ).classList.toggle(
    "active",
    page === "camera"
  );


  document.getElementById(
    "trainingTab"
  ).classList.toggle(
    "active",
    page === "training"
  );


  document.getElementById(
    "statsTab"
  ).classList.toggle(
    "active",
    page === "stats"
  );
}


// -------------------------
// BUTTONS
// -------------------------

function setupTrainingButtons() {

  document.getElementById(
    "trainBtn"
  ).onclick =
    trainModel;


  document.getElementById(
    "saveModelBtn"
  ).onclick =
    saveModel;


  document.getElementById(
    "loadModelBtn"
  ).onclick =
    loadModel;


  document.getElementById(
    "saveSamplesBtn"
  ).onclick =
    saveSamples;


  document.getElementById(
    "loadSamplesBtn"
  ).onclick =
    loadSamples;


  document.getElementById(
    "clearSamplesBtn"
  ).onclick =
    clearSamples;

  document.getElementById(
    "resetModelBtn"
  ).onclick =
    resetPersonalizedModel;
}


function setupStats() {

  document.getElementById(
    "resetStatsBtn"
  ).onclick =
    resetStats;
}


// -------------------------
// HELPERS
// -------------------------

function setStatus(message) {

  if (statusDiv) {

    statusDiv.innerText =
      message;

  }
}


function formatSeconds(milliseconds) {

  return (
    milliseconds / 1000
  ).toFixed(1) + "s";
}


function formatClock(seconds) {

  let minutes =
    Math.floor(
      seconds / 60
    );


  let remaining =
    Math.floor(
      seconds % 60
    );


  return (
    minutes +
    ":" +
    String(
      remaining
    ).padStart(2, "0")
  );
}
function init() {
  document.addEventListener('click', startSilentAudio, { once: true });
}

function startSilentAudio() {
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const gainNode = audioCtx.createGain();
  gainNode.gain.value = 0.0;
  const oscillator = audioCtx.createOscillator();
  oscillator.type = 'sine';
  oscillator.frequency.value = 440;
  oscillator.connect(gainNode);
  gainNode.connect(audioCtx.destination);
  oscillator.start();
}

init();
