import { releaseCanvas } from './renderPerformance';
import { drawBudingTriangle, type BudingPoint } from './budingTexture';

export type MeshTriangle = readonly [BudingPoint, BudingPoint, BudingPoint];
export interface MeshFace {
  source: MeshTriangle;
  target: MeshTriangle;
}
type MeshImage = HTMLImageElement | HTMLCanvasElement;
type MeshBounds = { x: number; y: number; width: number; height: number };

const vertexShader = `#version 300 es
in vec2 position;
in vec2 uv;
out vec2 samplePoint;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
  samplePoint = uv;
}`;
const fragmentShader = `#version 300 es
precision mediump float;
uniform sampler2D layerTexture;
in vec2 samplePoint;
out vec4 color;
void main() { color = texture(layerTexture, samplePoint); }`;

class WebGlMeshes {
  private readonly textures = new Map<MeshImage, WebGLTexture>();
  private readonly buffer: WebGLBuffer;
  private data = new Float32Array(0);
  private readonly program: WebGLProgram;

  constructor(readonly gl: WebGL2RenderingContext) {
    const compile = (kind: number, code: string) => {
      const shader = gl.createShader(kind);
      if (!shader) throw new Error('WebGL2 shader unavailable');
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('WebGL2 shader failed');
      return shader;
    };
    const vertex = compile(gl.VERTEX_SHADER, vertexShader);
    const fragment = compile(gl.FRAGMENT_SHADER, fragmentShader);
    const program = gl.createProgram();
    const buffer = gl.createBuffer();
    if (!program || !buffer) throw new Error('WebGL2 mesh unavailable');
    this.program = program;
    this.buffer = buffer;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('WebGL2 program failed');
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const position = gl.getAttribLocation(program, 'position');
    const uv = gl.getAttribLocation(program, 'uv');
    gl.enableVertexAttribArray(position);
    gl.enableVertexAttribArray(uv);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 16, 0);
    gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 16, 8);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.clearColor(0, 0, 0, 0);
  }

  dropTextures(images: readonly MeshImage[]): void {
    for (const image of images) {
      const texture = this.textures.get(image);
      if (texture) this.gl.deleteTexture(texture);
      this.textures.delete(image);
    }
  }

  dispose(): void {
    this.dropTextures([...this.textures.keys()]);
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteProgram(this.program);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    releaseCanvas(this.gl.canvas as HTMLCanvasElement);
  }

  get rasterPixels(): number {
    return this.gl.drawingBufferWidth * this.gl.drawingBufferHeight +
      [...this.textures.keys()].reduce((sum, image) => sum + image.width * image.height, 0);
  }

  private bindTexture(image: MeshImage): boolean {
    const { gl } = this;
    const cached = this.textures.get(image);
    if (cached) {
      this.textures.delete(image);
      this.textures.set(image, cached);
      gl.bindTexture(gl.TEXTURE_2D, cached);
      return true;
    }
    const texture = gl.createTexture();
    if (!texture) return false;
    if (this.textures.size >= 28) {
      const oldest = this.textures.entries().next().value;
      if (oldest) {
        this.textures.delete(oldest[0]);
        gl.deleteTexture(oldest[1]);
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteTexture(texture);
      return false;
    }
    this.textures.set(image, texture);
    return true;
  }

  draw(ctx: CanvasRenderingContext2D, image: MeshImage, faces: readonly MeshFace[], bounds: MeshBounds): boolean {
    const { gl } = this;
    if (gl.isContextLost() || !this.bindTexture(image)) return false;
    const { x, y, width, height } = bounds;
    const transform = ctx.getTransform();
    const scale = Math.max(.25, Math.min(4, Math.max(Math.hypot(transform.a, transform.b), Math.hypot(transform.c, transform.d))));
    const pixelWidth = Math.max(1, Math.ceil(width * scale));
    const pixelHeight = Math.max(1, Math.ceil(height * scale));
    if (pixelWidth > 2048 || pixelHeight > 2048) return false;
    const canvas = gl.canvas as HTMLCanvasElement;
    if (canvas.width < pixelWidth) canvas.width = 2 ** Math.ceil(Math.log2(pixelWidth));
    if (canvas.height < pixelHeight) canvas.height = 2 ** Math.ceil(Math.log2(pixelHeight));
    const bottom = gl.drawingBufferHeight - pixelHeight;
    const imageW = 'naturalWidth' in image ? image.naturalWidth : image.width;
    const imageH = 'naturalHeight' in image ? image.naturalHeight : image.height;
    const count = faces.length * 12;
    if (this.data.length < count) {
      this.data = new Float32Array(2 ** Math.ceil(Math.log2(count)));
      gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    }
    let vertex = 0;
    for (const { source, target } of faces) {
      for (let i = 0; i < 3; i++) {
        this.data[vertex++] = 2 * (target[i].x - x) / width - 1;
        this.data[vertex++] = 1 - 2 * (target[i].y - y) / height;
        this.data[vertex++] = source[i].x / imageW;
        this.data[vertex++] = source[i].y / imageH;
      }
    }
    gl.viewport(0, bottom, pixelWidth, pixelHeight);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, bottom, pixelWidth, pixelHeight);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, count);
    gl.drawArrays(gl.TRIANGLES, 0, faces.length * 3);
    ctx.drawImage(gl.canvas as HTMLCanvasElement, 0, 0, pixelWidth, pixelHeight, x, y, width, height);
    return true;
  }
}

/** Shared offscreen mesh backend for the Canvas desktop stage and the OBS stage. */
export class BudingRigRenderer {
  private static hardware: WebGlMeshes | null | undefined;
  static get backend(): 'webgl2' | 'canvas2d' {
    return this.hardware && !this.hardware.gl.isContextLost() ? 'webgl2' : 'canvas2d';
  }

  static dropTextures(images: readonly MeshImage[]): void { this.hardware?.dropTextures(images); }
  static get rasterPixels(): number { return this.hardware?.rasterPixels ?? 0; }
  static releaseShared(): void {
    this.hardware?.dispose();
    this.hardware = undefined;
  }

  static draw(ctx: CanvasRenderingContext2D, image: MeshImage, faces: readonly MeshFace[], clip?: MeshBounds): void {
    if (!faces.length) return;
    if (this.hardware === undefined) {
      try {
        const canvas = ctx.canvas.ownerDocument.createElement('canvas');
        canvas.width = canvas.height = 128;
        canvas.addEventListener('webglcontextlost', event => event.preventDefault());
        canvas.addEventListener('webglcontextrestored', () => {
          if (this.hardware?.gl.canvas === canvas) this.hardware = undefined;
        });
        const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false });
        this.hardware = gl ? new WebGlMeshes(gl) : null;
      } catch {
        this.hardware = null;
      }
    }
    if (this.hardware) {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const { target } of faces) {
        for (const point of target) {
          left = Math.min(left, point.x);
          top = Math.min(top, point.y);
          right = Math.max(right, point.x);
          bottom = Math.max(bottom, point.y);
        }
      }
      left = Math.floor(left) - 1;
      top = Math.floor(top) - 1;
      right = Math.ceil(right) + 1;
      bottom = Math.ceil(bottom) + 1;
      const x = clip ? Math.max(left, clip.x) : left;
      const y = clip ? Math.max(top, clip.y) : top;
      const width = (clip ? Math.min(right, clip.x + clip.width) : right) - x;
      const height = (clip ? Math.min(bottom, clip.y + clip.height) : bottom) - y;
      try {
        if (width > 0 && height > 0 && this.hardware.draw(ctx, image, faces, { x, y, width, height })) return;
      } catch {
        this.hardware.dispose();
        this.hardware = null;
      }
    }
    for (const face of faces) drawBudingTriangle(ctx, image, face.source, face.target);
  }
}
