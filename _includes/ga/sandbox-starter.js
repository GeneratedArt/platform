// A flow field: noise becomes a direction, particles follow it.
const density  = 0.55;   // how many particles
const warp     = 0.38;   // how hard the field bends
const weight   = 0.45;   // stroke weight

let particles = [];

function setup() {
  createCanvas(700, 700);
  background(250, 250, 247);
  stroke(10, 10, 10, 40);
  for (let i = 0; i < density * 1400; i++) {
    particles.push(createVector(random(width), random(height)));
  }
}

function draw() {
  strokeWeight(0.35 + weight * 1.6);
  for (const p of particles) {
    const a = noise(p.x * 0.004, p.y * 0.004) * TWO_PI * (1 + warp * 4);
    const nx = p.x + cos(a) * 2.2, ny = p.y + sin(a) * 2.2;
    line(p.x, p.y, nx, ny);
    p.set(nx, ny);
    if (nx < 0 || nx > width || ny < 0 || ny > height) p.set(random(width), random(height));
  }
}
