/**
 * A small 3D scene as a film holds one, for the tests: a turning box with rounded edges, lit, drawn by `.hyper/three-gpu.js`.
 * Drawn from the time alone, off the page, then copied to the shown canvas in the same step, so any worker draws any frame alike.
 */
export const threeScene = (slot: string, seconds: number, width = 320, height = 180) => `<template id="${slot}">
  <div data-composition-id="${slot}" data-width="${width}" data-height="${height}" data-duration="${seconds}" data-requires-webgpu>
    <style>
      [data-composition-id="${slot}"] { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: #07080f; }
      [data-composition-id="${slot}"] canvas { position: absolute; inset: 0; display: block; }
    </style>
    <canvas id="${slot}-canvas" width="${width}" height="${height}"></canvas>
    <script src=".hyper/gsap.min.js"></script>
    <script src=".hyper/three-gpu.js"></script>
    <script>
      (function () {
        var paper = document.getElementById("${slot}-canvas").getContext("2d", { alpha: false });
        var gpu = document.createElement("canvas"); gpu.width = ${width}; gpu.height = ${height};
        var renderer, pipeline, scene, camera, box;
        async function build() {
          renderer = new THREE.WebGPURenderer({ canvas: gpu, antialias: true });
          await renderer.init();
          renderer.setPixelRatio(1); renderer.setSize(${width}, ${height}, false);
          scene = new THREE.Scene(); scene.background = new THREE.Color("#11152b");
          camera = new THREE.PerspectiveCamera(34, ${width} / ${height}, 0.1, 50); camera.position.set(0, 1.2, 6); camera.lookAt(0, 0, 0);
          scene.add(new THREE.HemisphereLight("#7f8fd0", "#0a0a14", 1.2));
          var sun = new THREE.DirectionalLight("#e9ecff", 2.4); sun.position.set(-3, 5, 4); scene.add(sun);
          box = new THREE.Mesh(new THREE.RoundedBoxGeometry(2, 2, 2, 5, 0.2), new THREE.MeshStandardNodeMaterial({ color: "#b8355a", roughness: 0.6, emissive: "#b8355a", emissiveIntensity: 0.15 }));
          scene.add(box);
          pipeline = new THREE.RenderPipeline(renderer);
          var pass = TSL.pass(scene, camera); pass.setMRT(TSL.mrt({ output: TSL.output, emissive: TSL.emissive }));
          pipeline.outputNode = pass.getTextureNode("output").add(TSL.bloom(pass.getTextureNode("emissive"), 0.3, 0.5, 0));
        }
        function renderAt(t) {
          if (!pipeline) return;
          box.rotation.set(0.35, t * 1.8, 0); box.position.x = Math.sin(t * 2) * 0.8;
          pipeline.render(); paper.drawImage(gpu, 0, 0);
          return renderer.backend.device.queue.onSubmittedWorkDone();
        }
        var clock = { t: 0 }, tl = gsap.timeline({ paused: true });
        tl.fromTo(clock, { t: 0 }, { t: ${seconds}, duration: ${seconds}, ease: "none", onUpdate: function () { renderAt(clock.t); } }, 0);
        window.addEventListener("hf-seek", function (event) { var done = renderAt(tl.time()); if (done && event.detail.waitUntil) event.detail.waitUntil(done); });
        window.__timelines = window.__timelines || {}; window.__timelines["${slot}"] = tl;
        window.__hf = window.__hf || {}; window.__hf.buildReady = window.__hf.buildReady || {};
        window.__hf.buildReady["${slot}"] = build().then(function () { return renderAt(tl.time()); });
      })();
    </script>
  </div>
</template>
`;
