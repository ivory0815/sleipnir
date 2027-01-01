/** Begrenzter Puffer: bei voller Kapazität fällt der älteste Eintrag heraus. */
export class RingBuffer<T> {
  private items: T[] = [];
  private droppedCount = 0;

  constructor(private readonly capacity: number) {}

  push(item: T): void {
    this.items.push(item);
    if (this.items.length > this.capacity) {
      this.items.shift();
      this.droppedCount++;
    }
  }

  get dropped(): number {
    return this.droppedCount;
  }

  toArray(): T[] {
    return [...this.items];
  }

  last(count: number): T[] {
    return this.items.slice(-count);
  }

  clear(): void {
    this.items = [];
    this.droppedCount = 0;
  }
}
