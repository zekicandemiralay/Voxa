// Ray casting through the volume. The geometry is a unit cube in texture
// coordinates; its model matrix places it in patient space.
export const vertexShader = /* glsl */ `
  out vec3 vTex;
  void main() {
    vTex = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// mode: 0 = surface at a threshold, 1 = see-through volume, 2 = maximum intensity
export const fragmentShader = /* glsl */ `
  precision highp float;
  precision highp sampler3D;

  in vec3 vTex;
  out vec4 outColor;

  uniform sampler3D voxels;
  uniform sampler3D occupancy;
  uniform sampler2D meshDepth;
  uniform bool useMeshDepth;
  uniform vec2 resolution;
  uniform vec3 rayDirection;      // texture units per millimetre
  uniform mat4 textureToClip;
  uniform mat4 clipToTexture;
  uniform mat3 gradientToWorld;
  uniform vec3 viewDirection;     // world
  uniform vec3 voxelSize;         // one voxel in texture units
  uniform vec3 blockSize;
  uniform vec3 gridSize;
  uniform vec3 clipMin;
  uniform vec3 clipMax;
  uniform float stepLength;       // millimetres
  uniform float meshBias;         // millimetres
  uniform float referenceStep;    // millimetres, for opacity correction
  uniform int mode;
  uniform float threshold;
  uniform float rampLow;
  uniform float rampHigh;
  uniform float density;
  uniform vec3 lowColor;
  uniform vec3 highColor;
  // A separated scan: which part each place belongs to (0 = none), what to show
  // of it, and whether to colour the parts.
  uniform sampler3D partMap;
  uniform bool useParts;
  uniform bool tint;
  uniform vec3 partScale;
  uniform float partShown[5];
  uniform vec3 partColor[5];

  // The low three bits are the part; the fourth marks a loose speck that goes with it.
  int partAt(vec3 p) { return min(4, int(texture(partMap, p * partScale).r * 255.0 + 0.5) & 7); }

  float value(vec3 p) {
    if (useParts && partShown[partAt(p)] < 0.5) return 0.0;
    return texture(voxels, p).r;
  }

  vec3 colorAt(vec3 p, vec3 color) {
    if (!useParts || !tint) return color;
    int part = partAt(p);
    return part == 0 ? color : partColor[part];
  }

  float random(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

  // Distance along the ray to the far side of the empty-space block holding p.
  float blockExit(vec3 p, vec3 dir) {
    vec3 cell = floor(p / blockSize);
    vec3 edge = (cell + step(vec3(0.0), dir)) * blockSize;
    vec3 t = (edge - p) / dir;
    return max(0.0, min(min(t.x, t.y), t.z));
  }

  vec3 shade(vec3 p, vec3 color) {
    vec3 d = voxelSize * 1.2;
    vec3 gradient = vec3(
      value(p + vec3(d.x, 0.0, 0.0)) - value(p - vec3(d.x, 0.0, 0.0)),
      value(p + vec3(0.0, d.y, 0.0)) - value(p - vec3(0.0, d.y, 0.0)),
      value(p + vec3(0.0, 0.0, d.z)) - value(p - vec3(0.0, 0.0, d.z))
    ) / (2.0 * d);
    vec3 normal = gradientToWorld * gradient;
    float len = length(normal);
    if (len < 1e-6) return color * 0.6;
    normal /= len;
    float facing = abs(dot(normal, viewDirection));
    float specular = pow(facing, 60.0) * 0.1;
    return color * (0.22 + 0.78 * facing) + vec3(specular);
  }

  float depthAt(vec3 p) {
    vec4 clip = textureToClip * vec4(p, 1.0);
    return clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
  }

  void main() {
    // Keep division safe for rays running exactly along an axis.
    vec3 dir = rayDirection;
    dir = mix(dir, vec3(1e-7), vec3(lessThan(abs(dir), vec3(1e-7))));

    vec3 origin = vTex - dir * 5000.0;
    vec3 perUnit = 1.0 / dir;
    vec3 a = (clipMin - origin) * perUnit;
    vec3 b = (clipMax - origin) * perUnit;
    vec3 near = min(a, b);
    vec3 far = max(a, b);
    float tStart = max(max(near.x, near.y), near.z);
    float tEnd = min(min(far.x, far.y), far.z);

    // Stop where an opaque surface (a scan, a tooth) is in front. A little before it: a tooth
    // drawn on the very edge of the scan it was found in must win there, and not
    // flicker with it. Anything of the scan further in front than that hides the surface.
    float limit = 1.0;
    if (useMeshDepth) {
      vec2 uv = gl_FragCoord.xy / resolution;
      limit = texture(meshDepth, uv).r;
      if (limit < 1.0) {
        vec4 hit = clipToTexture * vec4(uv * 2.0 - 1.0, limit * 2.0 - 1.0, 1.0);
        vec3 p = hit.xyz / hit.w;
        tEnd = min(tEnd, dot(p - origin, dir) / dot(dir, dir) - meshBias);
      }
    }

    outColor = vec4(0.0);
    gl_FragDepth = limit;
    if (tEnd <= tStart) return;

    float t = tStart + stepLength * random(gl_FragCoord.xy);
    float previous = t;
    float skipBelow = mode == 0 ? threshold : (mode == 1 ? rampLow : 0.0);
    float best = 0.0;
    vec4 sum = vec4(0.0);

    for (int i = 0; i < 4096; i++) {
      if (t > tEnd) break;
      vec3 p = origin + dir * t;

      float top = texture(occupancy, (floor(p / blockSize) + 0.5) / gridSize).r;
      if (top < (mode == 2 ? best : skipBelow)) {
        previous = t + blockExit(p, dir);
        t = previous + stepLength * 0.05;
        continue;
      }

      float v = value(p);
      if (mode == 0) {
        if (v >= threshold) {
          float lo = previous;
          float hi = t;
          for (int k = 0; k < 5; k++) {
            float mid = 0.5 * (lo + hi);
            if (value(origin + dir * mid) >= threshold) hi = mid; else lo = mid;
          }
          vec3 surface = origin + dir * hi;
          // A little inside, so the gradient is taken across the surface.
          vec3 inside = surface + dir * 0.4 * stepLength;
          outColor = vec4(shade(inside, colorAt(inside, highColor)), 1.0);
          gl_FragDepth = depthAt(surface);
          return;
        }
      } else if (mode == 1) {
        float amount = smoothstep(rampLow, rampHigh, v);
        if (amount > 0.0) {
          float alpha = 1.0 - pow(1.0 - clamp(amount * density, 0.0, 0.98), stepLength / referenceStep);
          vec3 color = colorAt(p, mix(lowColor, highColor, smoothstep(rampLow, rampHigh, v)));
          color = shade(p, color);
          sum.rgb += (1.0 - sum.a) * alpha * color;
          sum.a += (1.0 - sum.a) * alpha;
          if (sum.a > 0.97) break;
        }
      } else {
        best = max(best, v);
      }
      previous = t;
      t += stepLength;
    }

    if (mode == 1) {
      outColor = sum;
    } else if (mode == 2) {
      float g = clamp((best - rampLow) / max(1e-5, rampHigh - rampLow), 0.0, 1.0);
      outColor = vec4(vec3(g) * (g > 0.0 ? 1.0 : 0.0), g > 0.0 ? 1.0 : 0.0);
    }
  }
`;
