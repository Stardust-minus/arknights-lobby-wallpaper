// lobby/plane.js — a UGUI Image of a world-space canvas drawn as a Pixi mesh: its four corners projected by the
// lobby camera every frame (the planes face the camera within half a degree, so the texture's affine interpolation
// over the two triangles is exact to a small fraction of a pixel).

export class Plane {
  /**
   * @param {any} P PIXI @param {any} holder a container in the stage that is updated but never rendered (the lobby draws
   * its planes itself, in Unity's order) @param {any} texture @param {number[]} [uv] u0, v0, u1, v1 (Pixi: v down)
   */
  constructor(P, holder, texture, uv = [0, 0, 1, 1]) {
    this.P = P;
    const [u0, v0, u1, v1] = uv;
    this.mesh = new P.SimpleMesh(texture, new Float32Array(8), new Float32Array([u0, v0, u1, v0, u1, v1, u0, v1]), new Uint16Array([0, 1, 2, 0, 2, 3]));
    this.mesh.autoUpdate = true;
    holder.addChild(this.mesh);
    this.center = [0, 0, 0];
    this.alpha = 1;
    this.visible = true;
  }

  set texture(t) { this.mesh.texture = t; }
  get texture() { return this.mesh.texture; }

  setUv(u0, v0, u1, v1) {
    const b = this.mesh.geometry.getBuffer('aTextureCoord');
    b.data.set([u0, v0, u1, v0, u1, v1, u0, v1]);
    b.update();
  }

  /** The rect (world centre c, width w, height h, in the plane z = c[2]) through camera.project. */
  place(camera, c, w, h) {
    const v = this.mesh.geometry.getBuffer('aVertexPosition').data;
    const q = [0, 0, 0];
    const corners = [[c[0] - w / 2, c[1] + h / 2], [c[0] + w / 2, c[1] + h / 2], [c[0] + w / 2, c[1] - h / 2], [c[0] - w / 2, c[1] - h / 2]];
    for (let i = 0; i < 4; i++) { camera.project(corners[i][0], corners[i][1], c[2], q); v[i * 2] = q[0]; v[i * 2 + 1] = q[1]; }
    this.center[0] = c[0]; this.center[1] = c[1]; this.center[2] = c[2];
  }

  draw(renderer) {
    if (!this.visible || this.alpha <= 0) return;
    this.mesh.worldAlpha = this.alpha;
    this.mesh.render(renderer);
  }

  destroy() { this.mesh.parent?.removeChild(this.mesh); this.mesh.destroy(); }
}
