#version 440
// One radar frame, assembled from yr.no's tiles (Model.frameComposeCommand)
// into two images. `source` is the rain: yr.no's palette colours, with
// alpha the share of each pixel that is rain (dry and outside coverage are
// transparent); like every Image a ShaderEffect samples, premultiplied.
// `coverageMap` is the share of each pixel outside radar coverage, in its
// red channel. Outside coverage the map gets faint diagonal lines (fixed to
// screen pixels, so they stay crisp at any zoom) over a slight darkening.
// Coverage comes from one image for the whole loop, its latest
// observation: yr.no's frames disagree on it (a radar missing from one
// observation, forecast frames filling the gaps as they run ahead), which
// would make it change shape through the loop.
//
// The palette is made for a light map: light rain is pale cyan (#91e4ff),
// heavy rain deep blue (#0055ff), extreme rain purple (#7a0087). On a dark
// map that flips which stands out, so there (darkMap, 0 on light maps up
// to 1) the blues become a ramp that brightens with intensity instead:
// light rain a dim steel blue, partly see-through, rising to bright sky
// blue. Purples stay as they are.
layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;
layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    float strength;
    float dimStrength;
    float lineStrength;
    float lineSpacing;
    float lineWidth;
    vec4 lineColor;
    float darkMap;
};
layout(binding = 1) uniform sampler2D source;
layout(binding = 2) uniform sampler2D coverageMap;

void main() {
    vec4 c = texture(source, qt_TexCoord0);
    // The palette colour itself (straight, not premultiplied) and its
    // intensity level, read with its brightest channel scaled to 1: blue
    // stays full while green falls, 0 at the lightest blue, 1 at the
    // deepest. Purples (red up, green gone) are marked apart.
    vec3 base = c.rgb / max(c.a, 0.001);
    vec3 n = base / max(max(base.r, max(base.g, base.b)), 0.001);
    float level = clamp((1.0 - n.g - 0.1) / 0.6, 0.0, 1.0);
    float purple = smoothstep(0.15, 0.35, n.r) * (1.0 - smoothstep(0.3, 0.5, n.g));
    vec3 ramp = mix(mix(vec3(0.16, 0.33, 0.55), vec3(0.45, 0.80, 1.0), level), base, purple);
    vec3 col = mix(base, ramp, darkMap);
    float a = c.a * mix(1.0, mix(0.55, 1.0, level), darkMap);
    vec4 rain = vec4(col * a, a) * strength;

    float outside = texture(coverageMap, qt_TexCoord0).r;
    // 45° lines lineSpacing px apart and lineWidth px wide (may be under a
    // pixel): approximate pixel coverage, so thin lines fade rather than alias.
    float u = (gl_FragCoord.x + gl_FragCoord.y) * 0.70710678;
    float d = abs(mod(u, lineSpacing) - lineSpacing * 0.5);
    float cover = clamp(lineWidth * 0.5 + 0.5 - d, 0.0, 1.0) * min(1.0, lineWidth);
    float lineA = cover * lineStrength * outside;
    vec4 lines = vec4(lineColor.rgb * lineA, lineA);
    vec4 dim = vec4(0.0, 0.0, 0.0, dimStrength * outside);
    vec4 noData = lines + dim * (1.0 - lines.a);

    fragColor = (rain + noData * (1.0 - rain.a)) * qt_Opacity;
}
