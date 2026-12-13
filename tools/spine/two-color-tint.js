function installSpineTwoColorTint(PIXI) {
  const S = PIXI && PIXI.spine;
  if (!S || !S.SpineBase || !S.SpineSprite || !S.SpineMesh || !PIXI.BatchRenderer || !PIXI.MeshMaterial || S.SpineBase.twoColorTint) return false;
  const NAME = 'spineTwoColorBatch';
  // PIXI.BatchRenderer's default shader, plus the dark colour per vertex and spine-webgl's two-colour fragment
  const BATCH_VERTEX = `precision highp float;
attribute vec2 aVertexPosition;
attribute vec2 aTextureCoord;
attribute vec4 aColor;
attribute vec4 aDarkColor;
attribute float aTextureId;

uniform mat3 projectionMatrix;
uniform mat3 translationMatrix;
uniform vec4 tint;

varying vec2 vTextureCoord;
varying vec4 vColor;
varying vec4 vDark;
varying float vTextureId;

void main(void){
    gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);

    vTextureCoord = aTextureCoord;
    vTextureId = aTextureId;
    vColor = aColor * tint;
    vDark = aDarkColor;
}
`;
  const BATCH_FRAGMENT = `varying vec2 vTextureCoord;
varying vec4 vColor;
varying vec4 vDark;
varying float vTextureId;
uniform sampler2D uSamplers[%count%];

void main(void){
    vec4 color;
    %forloop%
    gl_FragColor.a = color.a * vColor.a;
    gl_FragColor.rgb = ((color.a - 1.0) * vDark.a + 1.0 - color.rgb) * vDark.rgb + color.rgb * vColor.rgb;
}
`;
  // PIXI.MeshMaterial's shader with the dark colour as a uniform (a mesh drawn on its own)
  const MESH_VERTEX = `attribute vec2 aVertexPosition;
attribute vec2 aTextureCoord;

uniform mat3 projectionMatrix;
uniform mat3 translationMatrix;
uniform mat3 uTextureMatrix;

varying vec2 vTextureCoord;

void main(void)
{
    gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);

    vTextureCoord = (uTextureMatrix * vec3(aTextureCoord, 1.0)).xy;
}
`;
  const MESH_FRAGMENT = `varying vec2 vTextureCoord;
uniform vec4 uColor;
uniform vec4 uDark;

uniform sampler2D uSampler;

void main(void)
{
    vec4 color = texture2D(uSampler, vTextureCoord);
    gl_FragColor.a = color.a * uColor.a;
    gl_FragColor.rgb = ((color.a - 1.0) * uDark.a + 1.0 - color.rgb) * uDark.rgb + color.rgb * uColor.rgb;
}
`;
  const { Buffer, Color, Geometry, TYPES } = PIXI;
  const byte = (v) => (v > 0 ? (v < 1 ? (v * 255 + 0.5) | 0 : 255) : 0);
  /** A vertex's dark colour, RGBA bytes: rgb × alpha and a = 1 on a premultiplied page, rgb and a = 0 on a straight one. */
  const packDark = (d, alpha, premultiplied) => {
    const k = premultiplied ? alpha : 1;
    return ((premultiplied ? 255 : 0) << 24 | (d ? byte(d.b * k) << 16 | byte(d.g * k) << 8 | byte(d.r * k) : 0)) >>> 0;
  };
  /** PIXI.BatchGeometry with aDarkColor after aColor. */
  class TwoColorGeometry extends Geometry {
    constructor(_static = false) {
      super();
      this._buffer = new Buffer(null, _static, false);
      this._indexBuffer = new Buffer(null, _static, true);
      this.addAttribute('aVertexPosition', this._buffer, 2, false, TYPES.FLOAT)
        .addAttribute('aTextureCoord', this._buffer, 2, false, TYPES.FLOAT)
        .addAttribute('aColor', this._buffer, 4, true, TYPES.UNSIGNED_BYTE)
        .addAttribute('aDarkColor', this._buffer, 4, true, TYPES.UNSIGNED_BYTE)
        .addAttribute('aTextureId', this._buffer, 1, true, TYPES.FLOAT)
        .addIndex(this._indexBuffer);
    }
  }
  /** The batch of two-colour sprites and small meshes: PIXI.BatchRenderer with the dark colour beside the light one. */
  class TwoColorBatchRenderer extends PIXI.BatchRenderer {
    constructor(renderer) {
      super(renderer);
      this.setShaderGenerator({ vertex: BATCH_VERTEX, fragment: BATCH_FRAGMENT });
      this.geometryClass = TwoColorGeometry;
      this.vertexSize = 7;
    }
    packInterleavedGeometry(element, attributeBuffer, indexBuffer, aIndex, iIndex) {
      const { uint32View, float32View } = attributeBuffer;
      const packedVertices = aIndex / this.vertexSize;
      const uvs = element.uvs, indices = element.indices, vertexData = element.vertexData;
      const base = element._texture.baseTexture;
      const textureId = base._batchLocation;
      const alpha = Math.min(element.worldAlpha, 1);
      const premultiplied = base.alphaMode > 0;
      // the light colour exactly as PIXI.BatchRenderer packs it
      const light = Color.shared.setValue(element._tintRGB).toPremultiplied(alpha, premultiplied);
      const dark = packDark(element.darkColor, alpha, premultiplied);
      for (let i = 0; i < vertexData.length; i += 2) {
        float32View[aIndex++] = vertexData[i];
        float32View[aIndex++] = vertexData[i + 1];
        float32View[aIndex++] = uvs[i];
        float32View[aIndex++] = uvs[i + 1];
        uint32View[aIndex++] = light;
        uint32View[aIndex++] = dark;
        float32View[aIndex++] = textureId;
      }
      for (let i = 0; i < indices.length; i++) indexBuffer[iIndex++] = packedVertices + indices[i];
    }
  }
  let meshProgram = null;
  /** PIXI.MeshMaterial whose shader adds the dark colour (darkColor: the slot's, straight rgb) as uDark. */
  class TwoColorMeshMaterial extends PIXI.MeshMaterial {
    constructor(texture) {
      meshProgram ||= PIXI.Program.from(MESH_VERTEX, MESH_FRAGMENT, 'spine-two-color-mesh');
      super(texture, { program: meshProgram, uniforms: { uDark: new Float32Array([0, 0, 0, 1]) } });
      // a small mesh joins the two-colour batch, as a MeshMaterial's joins the default one
      this.batchable = true;
      this.pluginName = NAME;
      this.darkColor = null;
    }
    update() {
      super.update();
      const u = this.uniforms.uDark, d = this.darkColor, premultiplied = this.texture.baseTexture.alphaMode > 0;
      const k = premultiplied ? this._alpha : 1;
      u[0] = d ? d.r * k : 0; u[1] = d ? d.g * k : 0; u[2] = d ? d.b * k : 0; u[3] = premultiplied ? 1 : 0;
    }
  }
  /** The renderer's two-colour batch, made the first time it draws a two-colour slot (other renderers never get one). */
  const plugin = (renderer) => {
    if (renderer.plugins[NAME]) return;
    const batch = renderer.plugins[NAME] = new TwoColorBatchRenderer(renderer);
    if (renderer.gl) batch.contextChange();
  };
  // The sprite / mesh of a slot with a dark colour holds that slot's Slot#darkColor itself (spine-ts keeps one Color per
  // slot and changes it in place: setup pose, TwoColorTimeline), so each draw reads the current dark colour — the light
  // one SpineBase#update sets as `tint` — and nothing runs per update.
  class TwoColorSprite extends S.SpineSprite {
    constructor(texture) {
      super(texture);
      this.pluginName = NAME;
      this.darkColor = null;
    }
    _render(renderer) {
      plugin(renderer);
      super._render(renderer);
    }
  }
  class TwoColorMesh extends S.SpineMesh {
    constructor(texture, vertices, uvs, indices, drawMode) {
      super(texture, vertices, uvs, indices, drawMode);
      this.shader = new TwoColorMeshMaterial(texture);
      this._darkColor = null;
    }
    /** The slot's dark colour, for the batch (`darkColor` of the element) and the material alike. */
    get darkColor() { return this._darkColor; }
    set darkColor(color) { this._darkColor = this.shader.darkColor = color; }
    _render(renderer) {
      plugin(renderer);
      super._render(renderer);
    }
  }
  const proto = S.SpineBase.prototype;
  const { createSprite, createMesh, newSprite, newMesh } = proto;
  // set while createSprite / createMesh make the sprite / mesh of a slot with a dark colour
  let twoColor = false;
  proto.newSprite = function (texture) {
    return twoColor ? new TwoColorSprite(texture) : newSprite.call(this, texture);
  };
  proto.newMesh = function (texture, vertices, uvs, indices, drawMode) {
    return twoColor ? new TwoColorMesh(texture, vertices, uvs, indices, drawMode) : newMesh.call(this, texture, vertices, uvs, indices, drawMode);
  };
  proto.createSprite = function (slot, attachment, name) {
    if (!slot.darkColor) return createSprite.call(this, slot, attachment, name);
    twoColor = true;
    let sprite;
    try { sprite = createSprite.call(this, slot, attachment, name); } finally { twoColor = false; }
    if (sprite instanceof TwoColorSprite) sprite.darkColor = slot.darkColor;
    return sprite;
  };
  proto.createMesh = function (slot, attachment) {
    if (!slot.darkColor) return createMesh.call(this, slot, attachment);
    twoColor = true;
    let mesh;
    try { mesh = createMesh.call(this, slot, attachment); } finally { twoColor = false; }
    if (mesh instanceof TwoColorMesh) mesh.darkColor = slot.darkColor;
    return mesh;
  };
  S.SpineBase.twoColorTint = true;
  Object.assign(S, { TwoColorBatchRenderer, TwoColorMeshMaterial, TwoColorMesh, TwoColorSprite });
  return true;
}
