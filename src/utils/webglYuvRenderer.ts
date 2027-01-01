/**
 * Zero-copy WebGL2 planar I420 (YUV 4:2:0) -> RGB renderer.
 * Uploads Y (w x h), U (w/2 x h/2), and V (w/2 x h/2) planes directly as R8 textures
 * so browsers/WebViews perform color conversion on the GPU without CPU RGBA conversion
 * or ImageData allocations.
 */

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2((a_pos.x + 1.0) * 0.5, (1.0 - a_pos.y) * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// BT.709 limited-range (16..235 / 16..240) YUV -> RGB conversion.
const FRAG_SRC = `#version 300 es
precision mediump float;
uniform sampler2D u_texY;
uniform sampler2D u_texU;
uniform sampler2D u_texV;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  float y = texture(u_texY, v_uv).r;
  float u = texture(u_texU, v_uv).r - 0.5;
  float v = texture(u_texV, v_uv).r - 0.5;
  float yc = 1.16438356 * (y - 0.0627451);
  float r = yc + 1.79274107 * v;
  float g = yc - 0.21324861 * u - 0.53290933 * v;
  float b = yc + 2.11240179 * u;
  fragColor = vec4(clamp(vec3(r, g, b), 0.0, 1.0), 1.0);
}
`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export class WebGlYuvRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly posBuffer: WebGLBuffer;
  private readonly texY: WebGLTexture;
  private readonly texU: WebGLTexture;
  private readonly texV: WebGLTexture;
  private texWidth = 0;
  private texHeight = 0;
  private disposed = false;

  private constructor(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    posBuffer: WebGLBuffer,
    texY: WebGLTexture,
    texU: WebGLTexture,
    texV: WebGLTexture,
  ) {
    this.gl = gl;
    this.program = program;
    this.posBuffer = posBuffer;
    this.texY = texY;
    this.texU = texU;
    this.texV = texV;
  }

  static create(canvas: HTMLCanvasElement): WebGlYuvRenderer | null {
    if (typeof WebGL2RenderingContext === "undefined") {
      return null;
    }
    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
      });
    } catch {
      return null;
    }
    if (!gl) return null;

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vert || !frag) {
      if (vert) gl.deleteShader(vert);
      if (frag) gl.deleteShader(frag);
      return null;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      return null;
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }

    const posBuffer = gl.createBuffer();
    const texY = gl.createTexture();
    const texU = gl.createTexture();
    const texV = gl.createTexture();
    if (!posBuffer || !texY || !texU || !texV) {
      if (posBuffer) gl.deleteBuffer(posBuffer);
      if (texY) gl.deleteTexture(texY);
      if (texU) gl.deleteTexture(texU);
      if (texV) gl.deleteTexture(texV);
      gl.deleteProgram(program);
      return null;
    }

    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    const posLoc = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const configureTex = (tex: WebGLTexture, unit: number, uniformName: string) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const loc = gl.getUniformLocation(program, uniformName);
      if (loc) gl.uniform1i(loc, unit);
    };
    configureTex(texY, 0, "u_texY");
    configureTex(texU, 1, "u_texU");
    configureTex(texV, 2, "u_texV");
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    return new WebGlYuvRenderer(gl, program, posBuffer, texY, texU, texV);
  }

  renderI420(yuv: Uint8Array, width: number, height: number): boolean {
    if (this.disposed) return false;
    const w = width & ~1;
    const h = height & ~1;
    if (w < 2 || h < 2) return false;
    const yLen = w * h;
    const cw = w >> 1;
    const ch = h >> 1;
    const uvLen = cw * ch;
    if (yuv.byteLength !== yLen + uvLen * 2) return false;

    const gl = this.gl;
    if (gl.isContextLost?.()) return false;

    const yPlane = yuv.subarray(0, yLen);
    const uPlane = yuv.subarray(yLen, yLen + uvLen);
    const vPlane = yuv.subarray(yLen + uvLen, yLen + uvLen * 2);
    const resize = this.texWidth !== w || this.texHeight !== h;

    gl.useProgram(this.program);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const upload = (
      unit: number,
      tex: WebGLTexture,
      pw: number,
      ph: number,
      data: Uint8Array,
    ) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (resize) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, pw, ph, 0, gl.RED, gl.UNSIGNED_BYTE, data);
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, pw, ph, gl.RED, gl.UNSIGNED_BYTE, data);
      }
    };
    upload(0, this.texY, w, h, yPlane);
    upload(1, this.texU, cw, ch, uPlane);
    upload(2, this.texV, cw, ch, vPlane);

    if (resize) {
      this.texWidth = w;
      this.texHeight = h;
    }
    gl.viewport(0, 0, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    try {
      gl.deleteTexture(this.texY);
      gl.deleteTexture(this.texU);
      gl.deleteTexture(this.texV);
      gl.deleteBuffer(this.posBuffer);
      gl.deleteProgram(this.program);
    } catch {
      // ignore lost-context cleanup errors
    }
  }
}
