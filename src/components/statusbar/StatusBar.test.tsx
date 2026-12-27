import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { openPaths } from '../../store/actions';
import { getActiveTab, useSession } from '../../store/session';
import { useUi } from '../../store/ui';
import { installFakeBackend, type FakeBackend } from '../../test/fakeBackend';
import { StatusBar } from './StatusBar';

let backend: FakeBackend;
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const position = () => screen.getByLabelText('Position in folder');

/** Opens an image and pretends it was drawn, so that its size is known. */
async function show(path: string) {
  await openPaths([path]);
  useSession.getState().patchTab(getActiveTab()?.id ?? '', { natural: { width: 4000, height: 2000 } });
}

beforeEach(() => {
  backend = installFakeBackend();
  backend.addImage('/pics/a.png', { size: 1536 });
  backend.addImage('/pics/b.png');
  backend.addImage('/pics/c.gif', { animated: true });
  useUi.setState({ viewport: { width: 800, height: 600 } });
});

describe('StatusBar', () => {
  it('has little to say without an image', () => {
    render(<StatusBar />);
    expect(screen.getByText('No image')).toBeInTheDocument();
    expect(position()).toHaveTextContent('– / –');
    for (const name of ['Previous image', 'Next image', 'Zoom out', 'Zoom in', 'Fit to window']) {
      expect(button(name)).toBeDisabled();
    }
    expect(button('Full screen')).toBeEnabled();
  });

  it('describes the image that is shown', async () => {
    await show('/pics/a.png');
    render(<StatusBar />);
    expect(screen.getByText('a.png')).toHaveAttribute('title', '/pics/a.png');
    expect(screen.getByText('4000 × 2000')).toBeInTheDocument();
    expect(screen.getByText('1.5 KB')).toBeInTheDocument();
    expect(screen.getByText('PNG')).toBeInTheDocument();
    expect(await screen.findByText('1 / 3')).toBeInTheDocument();
  });

  it('walks the folder with the arrows', async () => {
    await show('/pics/a.png');
    render(<StatusBar />);

    await userEvent.click(button('Next image'));
    expect(await screen.findByText('b.png')).toBeInTheDocument();
    expect(position()).toHaveTextContent('2 / 3');

    await userEvent.click(button('Previous image'));
    await userEvent.click(button('Previous image'));
    expect(await screen.findByText('c.gif')).toBeInTheDocument();
    expect(position()).toHaveTextContent('3 / 3');
  });

  it('switches the order the folder is walked in', async () => {
    backend.addImage('/pics/0-newest.png', { modified: 1_800_000_000_000 });
    await show('/pics/a.png');
    render(<StatusBar />);
    expect(await screen.findByText('2 / 4')).toBeInTheDocument();

    await userEvent.click(button('Folder order: name'));
    expect(button('Folder order: date')).toHaveTextContent('Date');
    expect(await screen.findByText('1 / 4')).toBeInTheDocument();
  });

  it('shows the zoom and changes it', async () => {
    await show('/pics/a.png');
    render(<StatusBar />);
    expect(button('Zoom 20%')).toBeInTheDocument();
    expect(button('Fit to window')).toBeDisabled();

    await userEvent.click(button('Zoom in'));
    expect(button('Zoom 25%')).toBeInTheDocument();
    await userEvent.click(button('Zoom out'));
    expect(button('Zoom 10%')).toBeInTheDocument();

    // The percentage itself switches between fit and actual size.
    await userEvent.click(button('Zoom 10%'));
    expect(button('Zoom 20%')).toBeInTheDocument();
    await userEvent.click(button('Zoom 20%'));
    expect(button('Zoom 100%')).toBeInTheDocument();

    await userEvent.click(button('Fit to window'));
    expect(button('Zoom 20%')).toBeInTheDocument();
  });

  it('shows how far a conversion is', async () => {
    await show('/pics/c.gif');
    useSession.getState().patchTab(getActiveTab()?.id ?? '', { conversion: 40 });
    render(<StatusBar />);
    expect(screen.getByRole('status')).toHaveTextContent('Converting to video… 40%');
    expect(screen.getByText('GIF')).toBeInTheDocument();
  });

  it('says when a GIF is played as video', async () => {
    await show('/pics/c.gif');
    const video = { src: 'asset://localhost/c.mp4', mime: 'video/mp4', codec: 'h264' as const };
    useSession.getState().patchTab(getActiveTab()?.id ?? '', { video });
    render(<StatusBar />);
    expect(screen.getByText('GIF as video')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('enters full screen', async () => {
    render(<StatusBar />);
    await userEvent.click(button('Full screen'));
    expect(useUi.getState().fullscreen).toBe(true);
  });
});
