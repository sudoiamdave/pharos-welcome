import {
  BackSide, BoxGeometry, CanvasTexture, Color, CylinderGeometry, Fog, Group, Mesh,
  MeshBasicMaterial, PlaneGeometry, RepeatWrapping, RingGeometry, Scene, SRGBColorSpace,
} from "three";
import { atlanticStops } from "./atlantic-stops";

export const room = {
  outerRadius: 18,
  innerRadius: 12.2,
  height: 6.2,
  signRadius: 17.78,
  signHeight: 1.67,
  signWidth: 3.04,
  signCenter: 1.98,
} as const;

const segments = 144;

export function stopAngle(index: number) {
  return index * 2 * Math.PI / atlanticStops.length;
}

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Gallery signage cannot be drawn");
  return { canvas, context };
}

function textureFrom(canvas: HTMLCanvasElement) {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function wallTexture() {
  const { canvas, context } = makeCanvas(128, 256);
  const plaster = context.createLinearGradient(0, 0, 0, canvas.height);
  plaster.addColorStop(0, "#e9d8b9");
  plaster.addColorStop(0.2, "#fff9ec");
  plaster.addColorStop(0.62, "#fcf0d9");
  plaster.addColorStop(1, "#e8d5b6");
  context.fillStyle = plaster;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#b59c7318";
  context.fillRect(0, 0, 1, canvas.height);
  context.fillStyle = "#fff9ed60";
  context.fillRect(1, 0, 2, canvas.height);
  const texture = textureFrom(canvas);
  texture.wrapS = RepeatWrapping;
  texture.repeat.x = 32;
  return texture;
}

function sandTexture() {
  const { canvas, context } = makeCanvas(128, 128);
  context.fillStyle = "#dcc6a1";
  context.fillRect(0, 0, canvas.width, canvas.height);
  let seed = 23;
  for (let index = 0; index < 700; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    context.fillStyle = index % 3 === 0 ? "#b2926d36" : "#fff1d334";
    context.fillRect(seed % 128, (seed >>> 8) % 128, 1 + index % 2, 1);
  }
  const texture = textureFrom(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(30, 30);
  texture.anisotropy = 4;
  return texture;
}

function printSign(index: number) {
  const { canvas, context } = makeCanvas(1000, 552);
  const stop = atlanticStops[index];
  context.fillStyle = "#fff9ec";
  context.fillRect(0, 0, canvas.width, canvas.height);

  context.fillStyle = "#165653";
  context.font = '600 32px "Instrument Sans Variable", sans-serif';
  context.fillText(`${index + 1} / ${atlanticStops.length}`, 56, 90);
  context.fillRect(56, 124, 71, 4);

  context.fillStyle = "#18363b";
  context.font = '650 96px "Instrument Sans Variable", sans-serif';
  context.fillText(stop.title, 54, 242, 550);

  context.fillStyle = "#40595e";
  context.font = '400 38px "Instrument Sans Variable", sans-serif';
  let line = "";
  let baseline = 328;
  for (const word of stop.description.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (context.measureText(next).width <= 518) {
      line = next;
      continue;
    }
    context.fillText(line, 56, baseline);
    line = word;
    baseline += 47;
  }
  context.fillText(line, 56, baseline);

  const photo = { x: 644, y: 31, width: 325, height: 490 };
  context.fillStyle = "#d7c5a7";
  context.fillRect(photo.x, photo.y, photo.width, photo.height);
  const texture = textureFrom(canvas);

  return {
    texture,
    drawPhoto(image: HTMLImageElement) {
      const width = image.naturalHeight * photo.width / photo.height;
      context.drawImage(image, (image.naturalWidth - width) / 2, 0, width, image.naturalHeight,
        photo.x, photo.y, photo.width, photo.height);
      texture.needsUpdate = true;
    },
  };
}

export function createAtlanticRoom(onPhotoLoad: () => void) {
  const scene = new Scene();
  scene.background = new Color("#fff4dc");
  scene.fog = new Fog("#f6e8cd", 8, 27);

  const wall = wallTexture();
  const sand = sandTexture();
  const inside = new MeshBasicMaterial({ map: wall, side: BackSide });
  const outside = new MeshBasicMaterial({ map: wall, color: "#efe3cd" });

  function addWall(radius: number, height: number, level: number, material: MeshBasicMaterial) {
    const mesh = new Mesh(new CylinderGeometry(radius, radius, height, segments, 1, true), material);
    mesh.position.y = level;
    scene.add(mesh);
  }

  function addBand(inner: number, outer: number, level: number, color: string, facingUp = true) {
    const band = new Mesh(new RingGeometry(inner, outer, segments), new MeshBasicMaterial({ color }));
    band.rotation.x = facingUp ? -Math.PI / 2 : Math.PI / 2;
    band.position.y = level;
    scene.add(band);
  }

  addWall(room.outerRadius, room.height, room.height / 2, inside);
  addWall(room.innerRadius, room.height, room.height / 2, outside);

  const floor = new Mesh(new RingGeometry(room.innerRadius, room.outerRadius, segments), new MeshBasicMaterial({ map: sand }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  addBand(room.innerRadius, room.outerRadius, room.height, "#f4e8d0", false);
  addBand(17.21, 17.25, 0.003, "#ac8d62");
  addBand(12.65, 12.68, 0.003, "#b49a74");

  const base = new MeshBasicMaterial({ color: "#c0a178", side: BackSide });
  const lip = new MeshBasicMaterial({ color: "#f7e5c6", side: BackSide });
  addWall(17.97, 0.18, 0.09, base);
  addWall(17.94, 0.045, 0.198, lip);
  addWall(17.94, 0.085, 5.82, lip);

  const frame = new MeshBasicMaterial({ color: "#805b3d" });
  const inset = new MeshBasicMaterial({ color: "#bc9268" });
  const frameGeometry = new BoxGeometry(room.signWidth, room.signHeight, 0.11);
  const insetGeometry = new BoxGeometry(room.signWidth - 0.064, room.signHeight - 0.064, 0.04);
  const printGeometry = new PlaneGeometry(room.signWidth - 0.11, room.signHeight - 0.11);

  const signs = atlanticStops.map((stop, index) => {
    const angle = stopAngle(index);
    const board = new Group();
    board.name = stop.title;
    board.position.set(Math.sin(angle) * room.signRadius, room.signCenter, -Math.cos(angle) * room.signRadius);
    board.rotation.y = -angle;

    const panel = new Mesh(insetGeometry, inset);
    panel.position.z = 0.059;
    const sign = printSign(index);
    const print = new Mesh(printGeometry, new MeshBasicMaterial({ map: sign.texture }));
    print.position.z = 0.081;
    board.add(new Mesh(frameGeometry, frame), panel, print);
    scene.add(board);
    return sign;
  });

  const image = new Image();
  image.onload = () => {
    for (const sign of signs) sign.drawPhoto(image);
    onPhotoLoad();
  };
  image.src = "/atlantic-swell.jpg";

  return {
    scene,
    dispose() {
      image.onload = null;
      wall.dispose();
      sand.dispose();
      for (const sign of signs) sign.texture.dispose();
      const geometries = new Set<Mesh["geometry"]>();
      const materials = new Set<MeshBasicMaterial>();
      scene.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        geometries.add(object.geometry);
        materials.add(object.material);
      });
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      scene.clear();
    },
  };
}
